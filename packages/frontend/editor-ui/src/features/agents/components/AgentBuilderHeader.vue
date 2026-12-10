<script setup lang="ts">
/**
 * Top header bar for the agent builder. Hosts breadcrumb navigation,
 * agent switcher, publish button, and the existing action-menu dropdown.
 *
 * Navigation intents are emitted as events, except for the project breadcrumb
 * which links back to the owning project/personal page.
 */
import { computed, onMounted, ref, useCssModule, useTemplateRef } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import {
	N8nBadge,
	N8nBreadcrumbs,
	N8nButton,
	N8nDropdownMenu,
	N8nDropdownMenuItem,
	N8nIcon,
	N8nInlineTextEdit,
	N8nHoverCard,
	N8nText,
	useDropdownSearch,
} from '@n8n/design-system';
import type { IconOrEmoji, PathItem } from '@n8n/design-system';
import type { DropdownMenuItemProps } from '@n8n/design-system';
import type { ActionDropdownItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useAgentFolderBreadcrumb } from '../composables/useAgentFolderBreadcrumb';
import { PROJECT_AGENTS } from '@/features/agents/constants';

import AgentPublishButton from './AgentPublishButton.vue';
import AgentSetupTasks from './AgentSetupTasks/AgentSetupTasks.vue';
import type { SetupTask, SetupTaskId } from './AgentSetupTasks/agentSetupTasks.registry';
import { useCreateAgent } from '../composables/useCreateAgent';
import { useProjectAgentsList } from '../composables/useProjectAgentsList';
import type { AgentResource } from '../types';

const props = defineProps<{
	agent: AgentResource | null;
	projectId: string;
	agentId: string;
	projectName: string | null;
	projectIcon: IconOrEmoji;
	headerActions: Array<ActionDropdownItem<string>>;
	isUnsaved?: boolean;
	saveStatus?: 'idle' | 'saving' | 'saved';
	beforeRevertToPublished?: () => Promise<void> | void;
	artifactMode?: boolean;
	/** True while the AI is actively building/mutating this agent in artifact mode — disables publish/revert/unpublish without hiding them. */
	editingLocked?: boolean;
	configValidationStatus?: 'valid' | 'invalid' | null;
	configValidationIssues?: AgentConfigValidationIssue[];
	beforePublish?: () => Promise<boolean>;
	tasks?: Array<SetupTask<SetupTaskId>>;
	visualizing?: boolean;
	canvasBuilder?: boolean;
	name?: string;
	canEdit?: boolean;
}>();

const emit = defineEmits<{
	'header-action': [item: string];
	visualize: [];
	settings: [];
	rename: [name: string];
	'publish-ready': [ready: boolean];
	published: [agent: AgentResource];
	unpublished: [agent: AgentResource];
	reverted: [agent: AgentResource];
	'switch-agent': [agentId: string];
	'open-publish-timeline': [];
	'setup-task-action': [task: SetupTask];
}>();

const i18n = useI18n();
const router = useRouter();
const $style = useCssModule();
const publishButton = ref<InstanceType<typeof AgentPublishButton>>();

const { createAgent } = useCreateAgent();
const { list: agentsList, ensureLoaded } = useProjectAgentsList(computed(() => props.projectId));
onMounted(() => {
	if (props.artifactMode) return;
	void ensureLoaded();
});

const projectRoute = computed<RouteLocationRaw>(() => ({
	name: PROJECT_AGENTS,
	params: { projectId: props.projectId },
}));

const folderBreadcrumbs = useAgentFolderBreadcrumb(
	computed(() => props.projectId),
	computed(() => props.agent?.parentFolderId),
);

const breadcrumbItems = computed<PathItem[]>(() => [
	{
		id: props.projectId,
		icon: props.projectIcon,
		label: props.projectName ?? i18n.baseText('agents.builder.header.projectFallback'),
		href: router.resolve(projectRoute.value).href,
	},
	...folderBreadcrumbs.value,
]);

const agentDisplayName = computed(() => props.name ?? props.agent?.name ?? '…');
const isNameReadOnly = computed(() => Boolean(props.editingLocked) || props.canEdit === false);

function onRename(value: string) {
	const trimmed = value.trim();
	if (!trimmed || trimmed === agentDisplayName.value) return;
	emit('rename', trimmed);
}

function publishAgent() {
	return publishButton.value?.publish();
}

const headerElement = useTemplateRef<HTMLElement>('headerElement');
function focusVisualize() {
	headerElement.value?.querySelector<HTMLButtonElement>('[data-testid="agent-visualize"]')?.focus();
}
defineExpose({ publishAgent, focusVisualize });

const switcherOptions = computed<Array<DropdownMenuItemProps<string>>>(() => {
	const list = agentsList.value ?? [];
	const others = list.filter((a) => a.id !== props.agentId);
	if (others.length === 0) {
		return [
			{
				id: '__empty__',
				label: i18n.baseText('agents.builder.header.switcher.empty'),
				disabled: true,
			},
		];
	}
	return others.map((a) => ({
		id: a.id,
		label: a.name,
	}));
});

const { filteredItems: filteredSwitcherOptions, handleSearch: onSwitcherSearch } =
	useDropdownSearch(switcherOptions, { isSearchable: (item) => !item.disabled });

function onSwitcherSelect(id: string) {
	if (id === '__empty__') return;
	emit('switch-agent', id);
}

function onCreateAgent() {
	createAgent('dropdown', props.projectId);
}

function onBreadcrumbSelect(item: PathItem) {
	void router.push(
		item.id === props.projectId
			? projectRoute.value
			: {
					name: PROJECT_AGENTS,
					params: { projectId: props.projectId },
					query: { folderId: item.id },
				},
	);
}

/**
 * Converts an action item and its children to the dropdown menu format.
 */
function toMenuItem(
	action: ActionDropdownItem<string>,
): DropdownMenuItemProps<string, ActionDropdownItem<string>> {
	return {
		id: action.id,
		label: action.label,
		testId: action.testId,
		icon: { type: 'icon', value: action.icon ?? 'file' },
		disabled: action.disabled,
		divided: action.divided,
		checked: action.checked,
		class: action.id === 'delete' ? $style.destructiveItem : undefined,
		data: action,
		children: action.children?.map(toMenuItem),
	};
}

const menuItems = computed<Array<DropdownMenuItemProps<string, ActionDropdownItem<string>>>>(() =>
	props.headerActions.map(toMenuItem),
);

function onMenuSelect(id: string) {
	emit('header-action', id);
}
</script>

<template>
	<header ref="headerElement" :class="$style.header" data-testid="agent-builder-header">
		<div :class="$style.left">
			<N8nBreadcrumbs
				v-if="!props.artifactMode"
				:items="breadcrumbItems"
				theme="medium"
				@item-selected="onBreadcrumbSelect"
			>
				<template #append>
					<span :class="$style.crumbSeparator" aria-hidden="true">/</span>
					<N8nInlineTextEdit
						v-if="canvasBuilder"
						:key="agentId"
						:model-value="agentDisplayName"
						:placeholder="i18n.baseText('agents.builder.agent.name.placeholder')"
						:max-length="128"
						max-width="100%"
						:read-only="isNameReadOnly"
						:disabled="isNameReadOnly"
						:class="$style.nameInput"
						data-testid="agent-header-name-input"
						@update:model-value="onRename"
					/>
					<N8nDropdownMenu
						v-else
						:items="filteredSwitcherOptions"
						placement="bottom-start"
						data-testid="agent-header-switcher"
						searchable
						:search-placeholder="i18n.baseText('generic.search')"
						:empty-text="i18n.baseText('agents.noResults')"
						@search="onSwitcherSearch"
						@select="onSwitcherSelect"
					>
						<template #trigger>
							<N8nButton
								variant="ghost"
								size="small"
								:class="$style.switcherButton"
								:aria-label="i18n.baseText('agents.builder.header.switcher.ariaLabel')"
							>
								<span :class="[$style.switcherLabel, $style.agentSwitcherLabel]">{{
									agentDisplayName
								}}</span>
								<N8nIcon icon="chevron-down" :size="12" />
							</N8nButton>
						</template>
						<template #footer>
							<div :class="$style.switcherFooter">
								<N8nDropdownMenuItem
									id="__new_agent__"
									:label="i18n.baseText('agents.builder.header.switcher.newAgent')"
									:icon="{ type: 'icon', value: 'plus' }"
									test-id="agent-header-new-agent"
									@select="onCreateAgent"
								/>
							</div>
						</template>
					</N8nDropdownMenu>
					<N8nDropdownMenu
						v-if="!props.artifactMode && menuItems.length > 0"
						:items="menuItems"
						placement="bottom-start"
						:extra-popper-class="$style.headerActionsMenu"
						data-testid="agent-header-actions"
						@select="onMenuSelect"
					>
						<template #trigger>
							<N8nButton
								variant="ghost"
								size="medium"
								icon="ellipsis"
								icon-only
								:aria-label="i18n.baseText('node.moreActions')"
							/>
						</template>
					</N8nDropdownMenu>
				</template>
			</N8nBreadcrumbs>
		</div>
		<div :class="$style.right">
			<N8nButton
				v-if="canvasBuilder"
				variant="ghost"
				icon="settings"
				icon-only
				:aria-label="i18n.baseText('agents.builder.visualization.settings')"
				data-testid="agent-builder-settings"
				@click="emit('settings')"
			/>
			<span
				v-if="saveStatus && saveStatus !== 'idle'"
				:class="$style.saveStatus"
				data-testid="agent-header-save-status"
			>
				{{
					saveStatus === 'saving'
						? i18n.baseText('agents.builder.header.saving')
						: i18n.baseText('agents.builder.header.saved')
				}}
			</span>
			<N8nButton
				v-if="!artifactMode && agent && !canvasBuilder"
				variant="outline"
				:icon="visualizing ? 'arrow-left' : 'network'"
				:class="{ [$style.visualize]: !visualizing }"
				:aria-pressed="visualizing"
				data-testid="agent-visualize"
				data-attr="agent-visualize"
				@click="emit('visualize')"
				>{{
					i18n.baseText(
						visualizing
							? 'agents.builder.visualization.close'
							: 'agents.builder.visualization.open',
					)
				}}</N8nButton
			>
			<AgentSetupTasks
				v-if="!canvasBuilder && tasks && tasks.length > 0 && !agent?.isArchived"
				:agent-id="agentId"
				:tasks="tasks"
				@action="emit('setup-task-action', $event)"
			/>
			<N8nHoverCard side="bottom" align="end">
				<template #trigger>
					<N8nButton
						variant="ghost"
						size="medium"
						icon="circle-help"
						icon-only
						:aria-label="i18n.baseText('agents.builder.header.documentation')"
						href="https://blog.n8n.io/introducing-n8n-agents/"
						target="_blank"
						data-testid="agent-documentation-help"
					/>
				</template>
				<template #content>
					<a
						href="https://blog.n8n.io/introducing-n8n-agents/"
						target="_blank"
						rel="noopener noreferrer"
						:class="$style.documentationLink"
						data-testid="agent-documentation-link"
					>
						<N8nText step="sm" :class="$style.documentationTitle">
							{{ i18n.baseText('agents.builder.header.documentation') }}
							<N8nIcon icon="arrow-up-right" size="small" />
						</N8nText>
						<N8nText step="xs" color="text-base">{{
							i18n.baseText('agents.builder.header.documentation.description')
						}}</N8nText>
					</a>
				</template>
			</N8nHoverCard>
			<N8nBadge
				v-if="agent?.isArchived"
				variant="outline"
				data-testid="agent-header-archived-badge"
			>
				{{ i18n.baseText('workflows.item.archived') }}
			</N8nBadge>
			<AgentPublishButton
				v-else
				ref="publishButton"
				:agent="agent"
				:project-id="projectId"
				:agent-id="agentId"
				:is-saving="saveStatus === 'saving' || editingLocked"
				:show-publish-timeline="!artifactMode"
				:is-unsaved="isUnsaved"
				:before-revert-to-published="beforeRevertToPublished"
				:config-validation-status="configValidationStatus"
				:config-validation-issues="props.configValidationIssues ?? []"
				:before-publish="beforePublish"
				@publish-ready="emit('publish-ready', $event)"
				@open-publish-timeline="emit('open-publish-timeline')"
				@published="(a: AgentResource) => emit('published', a)"
				@unpublished="(a: AgentResource) => emit('unpublished', a)"
				@reverted="(a: AgentResource) => emit('reverted', a)"
			/>
		</div>
	</header>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion';

.visualize {
	--animation--shimmer--background: var(--color--purple-500);
	--animation--shimmer--foreground: var(--color--pink-500);
	@include motion.shimmer;
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--md);
	background-color: var(--background--surface);
	border-bottom: var(--border);
	flex-shrink: 0;
	height: var(--n8n--agent-builder-header-height, var(--height--4xl));
	overflow-x: auto;
	overflow-y: hidden;
	scrollbar-width: thin;
	scrollbar-color: var(--border-color) transparent;
}

.left {
	display: flex;
	align-items: center;
	flex: 0 0 auto;
	min-width: max-content;
}

.left :global(.n8n-breadcrumbs) {
	min-width: max-content;
}

.left :global(.n8n-breadcrumbs [data-test-id='breadcrumbs-item']) {
	display: flex;
	align-items: center;
	min-height: var(--height--md);
	padding: var(--spacing--2xs) var(--spacing--xs);
}

.left :global(.n8n-breadcrumbs [data-test-id='breadcrumbs-item'] *) {
	line-height: var(--line-height--sm);
}

.crumbSeparator {
	color: var(--border-color);
	margin-inline: var(--spacing--4xs);
	user-select: none;
	font-size: var(--font-size--xl);
}

.switcherButton {
	font-size: var(--font-size--sm);
	gap: var(--spacing--4xs);
	flex-shrink: 0;
}

.switcherLabel {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	line-height: var(--line-height--sm);
}

.agentSwitcherLabel {
	max-width: 240px;
}

.nameInput {
	color: var(--color--text--shade-1);
	font-size: var(--font-size--sm);
	padding: var(--spacing--3xs) var(--spacing--4xs) var(--spacing--4xs);
	min-width: 0;
}

.switcherFooter {
	border-top: var(--border);
	padding: var(--spacing--3xs);
}

.right {
	margin-left: auto;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	flex-shrink: 0;
	white-space: nowrap;
}

.saveStatus {
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
	user-select: none;
}

.headerActionsMenu {
	--n8n--dropdown-menu-width: var(--spacing--5xl);
}

.destructiveItem,
.destructiveItem * {
	color: var(--text-color--danger) !important;
}
.documentationLink {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--xs);
	border-radius: var(--radius--xs);
	color: var(--text-color);

	&:hover,
	&:focus-visible {
		background-color: var(--background--hover);
	}
}

.documentationTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
