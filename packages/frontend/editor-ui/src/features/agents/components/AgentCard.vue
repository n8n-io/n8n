<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import dateformat from 'dateformat';
import {
	N8nActionDropdown,
	N8nBadge,
	N8nCard,
	N8nIcon,
	N8nIconButton,
	N8nText,
	N8nTooltip,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { MODAL_CONFIRM } from '@/app/constants';
import PublicationIndicator from '@/app/components/PublicationIndicator.vue';
import TimeAgo from '@/app/components/TimeAgo.vue';
import { useToast } from '@n8n/composables/useToast';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useMcp, useMCPStore } from '@n8n/frontend-module-mcp';
import ProjectCardBadge from '@/features/collaboration/projects/components/ProjectCardBadge.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { ResourceType } from '@/features/collaboration/projects/projects.utils';
import { deleteAgent } from '../composables/useAgentApi';
import { useAgentArchive } from '../composables/useAgentArchive';
import { useAgentConfirmationModal } from '../composables/useAgentConfirmationModal';
import { useAgentPermissions } from '../composables/useAgentPermissions';
import { useAgentPublish } from '../composables/useAgentPublish';
import { useTalkToAgent } from '../composables/useTalkToAgent';
import { removeProjectAgentFromListCache } from '../composables/useProjectAgentsList';
import type { AgentListItem } from '../agent.types';
import type { AgentListRowResource, AgentResource } from '../types';
import { hasAgentUnpublishedChanges } from '../utils/agentPublication';
import { useFavoritesStore } from '@/app/stores/favorites.store';

const props = withDefaults(
	defineProps<{
		agent: AgentListItem;
		projectId: string;
		showFolderPath?: boolean;
		showOwnershipBadge?: boolean;
	}>(),
	{
		showFolderPath: false,
		showOwnershipBadge: false,
	},
);

const emit = defineEmits<{
	select: [agentId: string];
	published: [agent: AgentResource];
	unpublished: [agent: AgentResource];
	deleted: [agentId: string];
	archived: [agent: AgentResource];
	unarchived: [agent: AgentResource];
	'new-chat': [agentId: string, projectId: string];
	duplicate: [agentId: string];
	move: [agentId: string];
}>();

const locale = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const settingsStore = useSettingsStore();
const mcpStore = useMCPStore();
const projectsStore = useProjectsStore();
const mcp = useMcp();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const { publish, unpublish } = useAgentPublish();
const { isTalkToAgentEnabled, agentChatHref } = useTalkToAgent();

// The chat page only serves agents whose published version includes Chat; the list says so.
const isTalkToAgentDisabled = computed(() => props.agent.publishedIncludesN8nChat !== true);
const talkToAgentLabel = computed(() =>
	locale.baseText(
		isTalkToAgentDisabled.value
			? 'agents.list.actions.talkToAgent.unavailable'
			: 'agents.list.actions.talkToAgent',
	),
);
const talkToAgentHintId = useId();
const { archive, unarchive } = useAgentArchive();
const { canCreate, canUpdate, canDelete, canPublish, canUnpublish, canExecute } =
	useAgentPermissions(() => props.projectId);

const isPublished = computed(() => props.agent.activeVersionId !== null);
const showTalkToAgent = computed(
	() =>
		isTalkToAgentEnabled.value &&
		canExecute.value &&
		isPublished.value &&
		!props.agent.isArchived &&
		(props.agent.publishedIncludesN8nChat || props.agent.draftIncludesN8nChat),
);
const resourceTypeLabel = computed(() => locale.baseText('generic.agent').toLowerCase());
const badgeResource = computed<AgentListRowResource>(() => ({
	...props.agent,
	resourceType: 'agent',
}));

const hasUnpublishedChanges = computed(() => hasAgentUnpublishedChanges(props.agent));
const isUntitled = computed(() => props.agent.name === locale.baseText('agents.new.defaultName'));

const isMcpEnabled = computed(
	() => settingsStore.isModuleActive('mcp') && !!settingsStore.moduleSettings.mcp?.mcpAccessEnabled,
);

// Optimistic state so the action label flips without refetching the list
// (same pattern as the workflow card's 3-dot menu).
const mcpToggleStatus = ref<boolean | null>(null);

const isAvailableInMCP = computed(
	() => mcpToggleStatus.value ?? props.agent.availableInMCP ?? false,
);

watch([() => props.agent, () => props.agent.availableInMCP], () => {
	mcpToggleStatus.value = null;
});

// MCP tools refuse an archived agent, so the indicator would mislead.
const showMcpIndicator = computed(
	() => isMcpEnabled.value && isAvailableInMCP.value && !props.agent.isArchived,
);

const favoriteStore = useFavoritesStore();
const isFavorite = computed(() => favoriteStore.isFavorite(props.agent.id, 'agent'));

const archiveActions = computed((): Array<ActionDropdownItem<string>> => {
	if (!canDelete.value) return [];
	if (!props.agent.isArchived) {
		return [{ id: 'archive', label: locale.baseText('menuActions.archive'), divided: true }];
	}
	return [
		{
			id: 'delete',
			label: locale.baseText('agents.list.actions.delete'),
			divided: true,
			variant: 'destructive',
		},
		{ id: 'unarchive', label: locale.baseText('menuActions.unarchive') },
	];
});

const favoriteAction = computed(
	(): ActionDropdownItem<string> => ({
		id: 'toggleFavorite',
		label: locale.baseText(isFavorite.value ? 'favorites.remove' : 'favorites.add'),
	}),
);

const actions = computed(() => {
	// An archived agent is read-only. Offer only the favorite and archive actions.
	if (props.agent.isArchived) return [favoriteAction.value, ...archiveActions.value];

	const items: Array<ActionDropdownItem<string>> = [];

	if (canUpdate.value && settingsStore.isFoldersFeatureEnabled) {
		items.push({ id: 'move', label: locale.baseText('agents.folders.move') });
	}

	items.push({
		...favoriteAction.value,
		divided: !isPublished.value ? !canPublish.value : !canUnpublish.value,
	});

	if (canCreate.value) {
		items.push({
			id: 'duplicate',
			label: locale.baseText('agents.list.actions.duplicate'),
		});
	}

	if (isPublished.value && canUnpublish.value) {
		items.push({
			id: 'unpublish',
			label: locale.baseText('agents.list.actions.unpublish'),
		});
	} else if (!isPublished.value && canPublish.value) {
		items.push({
			id: 'publish',
			label: locale.baseText('agents.list.actions.publish'),
		});
	}

	if (isMcpEnabled.value && canUpdate.value) {
		items.push({
			id: 'toggleMCPAccess',
			label: locale.baseText(
				isAvailableInMCP.value
					? 'agents.list.actions.disableMCPAccess'
					: 'agents.list.actions.enableMCPAccess',
			),
			divided: true,
		});
	}

	return [...items, ...archiveActions.value];
});

const showActions = computed(() => actions.value.length > 0);

const formattedCreatedAtDate = computed(() => {
	const currentYear = new Date().getFullYear().toString();

	return dateformat(
		props.agent.createdAt,
		`d mmmm${String(props.agent.createdAt).startsWith(currentYear) ? '' : ', yyyy'}`,
	);
});

async function deleteArchivedAgent() {
	const confirmed = await openAgentConfirmationModal({
		title: locale.baseText('agents.delete.modal.title', {
			interpolate: { name: props.agent.name },
		}),
		description: locale.baseText('agents.delete.modal.description', {
			interpolate: { name: props.agent.name },
		}),
		isDestructive: true,
		confirmButtonText: locale.baseText('agents.delete.modal.button.delete'),
		cancelButtonText: locale.baseText('generic.cancel'),
	});
	if (confirmed !== MODAL_CONFIRM) return;
	await deleteAgent(rootStore.restApiContext, props.projectId, props.agent.id);
	removeProjectAgentFromListCache(props.projectId, props.agent.id);
	favoriteStore.removeFavoriteLocally(props.agent.id, 'agent');
	emit('deleted', props.agent.id);
}

async function onAction(action: string) {
	if (action === 'move') {
		emit('move', props.agent.id);

		return;
	}

	if (action === 'archive') {
		const updated = await archive(props.agent);
		if (updated) emit('archived', updated);
	} else if (action === 'unarchive') {
		const updated = await unarchive(props.agent);
		if (updated) emit('unarchived', updated);
	} else if (action === 'publish') {
		const updated = await publish(props.projectId, props.agent.id);
		if (updated) emit('published', updated);
	} else if (action === 'unpublish') {
		const updated = await unpublish(props.projectId, props.agent.id, props.agent.name);
		if (updated) emit('unpublished', updated);
	} else if (action === 'toggleFavorite') {
		await favoriteStore.toggleFavorite(props.agent.id, 'agent');
	} else if (action === 'toggleMCPAccess') {
		await toggleMCPAccess(!isAvailableInMCP.value);
	} else if (action === 'delete') {
		await deleteArchivedAgent();
	} else if (action === 'duplicate') {
		emit('duplicate', props.agent.id);
	}
}

async function toggleMCPAccess(enabled: boolean) {
	try {
		await mcpStore.toggleAgentMcpAccess(props.agent.id, enabled);
		mcpToggleStatus.value = enabled;
		if (enabled) {
			mcp.trackMcpAccessEnabledForAgent(props.agent.id);
		}
	} catch (error) {
		toast.showError(error, locale.baseText('agents.toggleMCP.error.title'));
	}
}
</script>

<template>
	<N8nCard
		:class="[$style.cardLink, { [$style.cardArchived]: agent.isArchived }]"
		data-test-id="agent-card"
		@click="emit('select', agent.id)"
	>
		<template #header>
			<N8nText
				tag="h2"
				:bold="!isUntitled"
				:color="isUntitled ? 'text-light' : undefined"
				:class="[
					$style.cardHeading,
					{ [$style.untitledName]: isUntitled, [$style.cardHeadingArchived]: agent.isArchived },
				]"
				data-test-id="agent-card-name"
			>
				{{ agent.name }}
				<N8nBadge
					v-if="!canUpdate"
					:class="$style.readonlyBadge"
					variant="outline"
					data-test-id="agent-card-readonly-badge"
				>
					{{ locale.baseText('agents.list.readonly') }}
				</N8nBadge>
			</N8nText>
		</template>
		<N8nText
			v-if="showFolderPath && agent.folderPath?.length"
			:class="$style.folderPath"
			size="small"
			color="text-light"
			>{{ agent.folderPath.join(' / ') }}</N8nText
		>
		<div :class="$style.cardDescription">
			<span>
				{{ locale.baseText('agents.list.updated') }}
				<TimeAgo :date="String(agent.updatedAt)" />
			</span>
			<span :class="$style.divider">|</span>
			<span>{{ locale.baseText('agents.list.created') }} {{ formattedCreatedAtDate }}</span>
			<span v-if="showMcpIndicator" :class="$style.divider">|</span>
			<span v-if="showMcpIndicator" :class="$style.mcpIndicator" data-test-id="agent-card-mcp">
				<N8nTooltip placement="right" :content="locale.baseText('agents.list.availableInMCP')">
					<N8nIcon icon="mcp" size="medium" />
				</N8nTooltip>
			</span>
		</div>
		<template #append>
			<div :class="$style.cardActions" @click.stop>
				<ProjectCardBadge
					v-if="showOwnershipBadge && agent.project"
					:resource="badgeResource"
					:resource-type="ResourceType.Agent"
					:resource-type-label="resourceTypeLabel"
					:personal-project="projectsStore.personalProject"
					:show-badge-border="false"
				/>
				<N8nText
					v-if="agent.isArchived"
					color="text-light"
					size="small"
					bold
					class="mr-2xs"
					data-test-id="agent-card-archived"
				>
					{{ locale.baseText('workflows.item.archived') }}
				</N8nText>
				<PublicationIndicator
					v-else-if="isPublished"
					:label="
						locale.baseText(
							hasUnpublishedChanges ? 'agents.list.changesToPublish' : 'agents.list.published',
						)
					"
					:variant="hasUnpublishedChanges ? 'warning' : 'success'"
					:data-state="hasUnpublishedChanges ? 'changes-to-publish' : 'published'"
					data-test-id="agent-card-publish-indicator"
				/>
				<template v-if="showTalkToAgent">
					<N8nTooltip as-child :content="talkToAgentLabel">
						<!--
						A link to the chat page while it is available; otherwise a focusable disabled
						button, so keyboard and screen reader users get the reason too.
					-->
						<N8nIconButton
							icon="message-circle-plus"
							variant="ghost"
							size="medium"
							:href="isTalkToAgentDisabled ? undefined : agentChatHref(agent.id)"
							:target="isTalkToAgentDisabled ? undefined : '_blank'"
							:disabled="isTalkToAgentDisabled"
							focusable-when-disabled
							:aria-label="locale.baseText('agents.list.actions.talkToAgent')"
							:aria-describedby="isTalkToAgentDisabled ? talkToAgentHintId : undefined"
							data-test-id="agent-card-talk-to-agent"
						/>
					</N8nTooltip>
					<span v-if="isTalkToAgentDisabled" :id="talkToAgentHintId" :class="$style.srOnly">
						{{ talkToAgentLabel }}
					</span>
				</template>
				<N8nTooltip
					v-if="!agent.isArchived"
					:content="locale.baseText('agents.list.actions.newTest')"
				>
					<N8nIconButton
						icon="flask-conical"
						variant="ghost"
						size="medium"
						:aria-label="locale.baseText('agents.list.actions.newTest')"
						data-test-id="agent-card-new-chat"
						@click="emit('new-chat', agent.id, projectId)"
					/>
				</N8nTooltip>
				<span v-if="showActions" data-test-id="agent-card-actions">
					<N8nActionDropdown
						:items="actions"
						:aria-label="
							locale.baseText('generic.moreActionsFor', { interpolate: { name: agent.name } })
						"
						placement="bottom-end"
						:modal="false"
						@select="onAction"
					/>
				</span>
			</div>
		</template>
	</N8nCard>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/breakpoints';

.srOnly {
	position: absolute;
	inline-size: 1px;
	block-size: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}

.cardLink {
	cursor: pointer;
	padding: 0;
	align-items: stretch;
}

.cardHeading {
	display: flex;
	align-items: center;
	font-size: var(--font-size--sm);
	word-break: break-word;
	padding: var(--spacing--sm) 0 0 var(--spacing--sm);
}

.untitledName {
	font-style: italic;
}

.cardHeadingArchived {
	color: var(--color--text--tint-1);
}

.cardArchived {
	background-color: var(--color--background--light-2);
	border-color: var(--color--foreground--tint-1);
	color: var(--color--text);
}

.readonlyBadge {
	margin-left: var(--spacing--3xs);
}

.cardDescription {
	min-height: var(--spacing--xl);
	display: flex;
	align-items: center;
	padding: 0 0 var(--spacing--sm) var(--spacing--sm);
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
	gap: var(--spacing--2xs);
	flex-wrap: wrap;
}

.folderPath {
	padding: 0 var(--spacing--sm);
	overflow-wrap: anywhere;
}

.mcpIndicator {
	display: inline-flex;
	align-items: center;
}

.divider {
	user-select: none;
}

.cardActions {
	display: flex;
	gap: var(--spacing--4xs);
	flex-direction: row;
	justify-content: center;
	align-items: center;
	align-self: stretch;
	padding: 0 var(--spacing--sm) 0 0;
	cursor: default;
}

@include breakpoints.breakpoint('sm-and-down') {
	.cardLink {
		--card--padding: 0 var(--spacing--sm) var(--spacing--sm);
		--card--append--width: 100%;

		flex-direction: column;
	}

	.cardActions {
		width: 100%;
		padding: 0 var(--spacing--sm) var(--spacing--sm);
		justify-content: end;
	}
}
</style>
