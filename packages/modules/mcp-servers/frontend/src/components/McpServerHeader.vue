<script setup lang="ts">
import type { McpServerListItem, McpServerResponse } from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import {
	isIconOrEmoji,
	N8nActionDropdown,
	N8nBreadcrumbs,
	N8nButton,
	N8nDropdownMenu,
	N8nDropdownMenuItem,
	N8nHoverCard,
	N8nIcon,
	N8nScrollArea,
	N8nText,
	useDropdownSearch,
	type ActionDropdownItem,
	type DropdownMenuItemProps,
	type IconOrEmoji,
	type PathItem,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { listMcpServers } from '../mcp-servers.api';
import { MCP_SERVERS_DOCS_URL, PROJECT_MCP_SERVERS } from '../mcp-servers.constants';
import { useMcpServerNaming } from '../mcp-servers.naming';

export type McpServerMenuAction = 'rename' | 'copy-share-link' | 'copy-url' | 'delete';

const EMPTY_OPTION_ID = '__empty__';
const DEFAULT_PROJECT_ICON: IconOrEmoji = { type: 'icon', value: 'layers' };

const props = withDefaults(
	defineProps<{
		server: McpServerResponse;
		projectId: string;
		menuActions: Array<ActionDropdownItem<McpServerMenuAction>>;
		canList: boolean;
		canCreate: boolean;
		artifactMode?: boolean;
	}>(),
	{
		artifactMode: false,
	},
);

const emit = defineEmits<{
	'menu-select': [action: McpServerMenuAction];
	'switch-server': [serverId: string];
	'create-server': [];
}>();

const i18n = useI18n();
const naming = useMcpServerNaming();
const router = useRouter();
const rootStore = useRootStore();
const latestFetch = useLatestFetch();

const projectServers = ref<McpServerListItem[]>([]);
let loadedProjectId: string | null = null;

async function loadProjectServers() {
	const isLatest = latestFetch.next();
	if (props.artifactMode || !props.canList) {
		loadedProjectId = null;
		projectServers.value = [];
		return;
	}
	if (loadedProjectId !== props.projectId) {
		loadedProjectId = props.projectId;
		projectServers.value = [];
	}
	try {
		const list = await listMcpServers(rootStore.restApiContext, props.projectId);
		if (!isLatest()) return;
		projectServers.value = list;
	} catch {
		// Keep the server page usable when the switcher list cannot load.
	}
}

watch(
	[() => props.projectId, () => props.server.id, () => props.canList, () => props.artifactMode],
	() => {
		void loadProjectServers();
	},
	{ immediate: true },
);

const isOwnPersonalProject = computed(() => {
	if (props.server.project.type !== 'personal') return false;
	const personal = capabilityRegistry.tryUse(capabilities.projectContext)?.personalProject?.();
	return personal?.id === props.projectId;
});

const projectIcon = computed<IconOrEmoji>(() => {
	if (isOwnPersonalProject.value) {
		return { type: 'icon', value: 'user' };
	}
	const current = capabilityRegistry.tryUse(capabilities.projectContext)?.currentProject();
	if (current?.id === props.projectId && isIconOrEmoji(current.icon)) {
		return current.icon;
	}
	return DEFAULT_PROJECT_ICON;
});

const projectLabel = computed(() =>
	isOwnPersonalProject.value
		? i18n.baseText('projects.menu.personal')
		: props.server.project.name || i18n.baseText('mcpServers.server.header.projectFallback'),
);

const projectRoute = computed(() => ({
	name: VIEWS.PROJECTS_WORKFLOWS,
	params: { projectId: props.projectId },
}));

const mcpListRoute = computed(() => ({
	name: PROJECT_MCP_SERVERS,
	params: { projectId: props.projectId },
}));

const breadcrumbItems = computed<PathItem[]>(() => [
	{
		id: props.projectId,
		icon: projectIcon.value,
		label: projectLabel.value,
		href: router.resolve(projectRoute.value).href,
	},
	{
		id: PROJECT_MCP_SERVERS,
		label: naming.text('tab'),
		href: router.resolve(mcpListRoute.value).href,
	},
]);

const switcherOptions = computed<Array<DropdownMenuItemProps<string>>>(() => {
	const others = projectServers.value.filter((item) => item.id !== props.server.id);
	if (others.length === 0) {
		return [
			{
				id: EMPTY_OPTION_ID,
				label: naming.text('switcherEmpty'),
				disabled: true,
			},
		];
	}
	return others.map((item) => ({
		id: item.id,
		label: item.name,
	}));
});

const { filteredItems: filteredSwitcherOptions, handleSearch: onSwitcherSearch } =
	useDropdownSearch(switcherOptions, { isSearchable: (item) => !item.disabled });

function onSwitcherSelect(id: string) {
	if (id === EMPTY_OPTION_ID) return;
	emit('switch-server', id);
}

function onSwitcherOpenChange(open: boolean) {
	if (!open) onSwitcherSearch('');
}

function onBreadcrumbSelect(item: PathItem) {
	if (item.id === props.projectId) {
		void router.push(projectRoute.value);
		return;
	}
	if (item.id === PROJECT_MCP_SERVERS) {
		void router.push(mcpListRoute.value);
	}
}
</script>

<template>
	<header :class="$style.header" data-test-id="mcp-server-header">
		<N8nScrollArea
			:class="$style.leftScroll"
			:enable-vertical-scroll="false"
			enable-horizontal-scroll
			edge-fade="x"
		>
			<div :class="$style.left">
				<N8nBreadcrumbs
					v-if="!props.artifactMode"
					:items="breadcrumbItems"
					theme="medium"
					:highlight-last-item="false"
					:class="$style.breadcrumbs"
					data-test-id="mcp-server-breadcrumbs"
					@item-selected="onBreadcrumbSelect"
				>
					<template #append>
						<span :class="$style.crumbSeparator" aria-hidden="true">/</span>
						<N8nDropdownMenu
							:items="filteredSwitcherOptions"
							placement="bottom-start"
							searchable
							:search-placeholder="i18n.baseText('generic.search')"
							:empty-text="naming.text('listNoResults')"
							data-test-id="mcp-server-header-switcher"
							@search="onSwitcherSearch"
							@select="onSwitcherSelect"
							@update:model-value="onSwitcherOpenChange"
						>
							<template #trigger>
								<N8nButton
									variant="ghost"
									size="small"
									:class="$style.switcherButton"
									:aria-label="
										i18n.baseText('mcpServers.server.header.switcher.ariaLabel', {
											interpolate: { name: props.server.name },
										})
									"
									data-test-id="mcp-server-switcher-trigger"
								>
									<span :class="$style.switcherLabel">{{ props.server.name }}</span>
									<N8nIcon icon="chevron-down" :size="12" />
								</N8nButton>
							</template>
							<template v-if="props.canCreate" #footer>
								<div :class="$style.switcherFooter">
									<N8nDropdownMenuItem
										id="__new_mcp_server__"
										:label="naming.text('switcherNew')"
										:icon="{ type: 'icon', value: 'plus' }"
										test-id="mcp-server-header-new-server"
										@select="emit('create-server')"
									/>
								</div>
							</template>
						</N8nDropdownMenu>
					</template>
				</N8nBreadcrumbs>
				<span v-if="props.menuActions.length > 0" data-test-id="mcp-server-menu">
					<N8nActionDropdown
						:items="props.menuActions"
						activator-icon="ellipsis"
						activator-size="medium"
						icon-size="medium"
						:aria-label="i18n.baseText('mcpServers.server.menu')"
						:extra-popper-class="$style.headerActionsMenu"
						placement="bottom-start"
						@select="emit('menu-select', $event)"
					/>
				</span>
			</div>
		</N8nScrollArea>
		<div :class="$style.right">
			<N8nHoverCard side="bottom" align="end">
				<template #trigger>
					<N8nButton
						variant="ghost"
						size="medium"
						icon="circle-help"
						icon-only
						:aria-label="i18n.baseText('mcpServers.server.header.documentation')"
						:href="MCP_SERVERS_DOCS_URL"
						target="_blank"
						data-test-id="mcp-server-documentation-help"
					/>
				</template>
				<template #content>
					<a
						:href="MCP_SERVERS_DOCS_URL"
						target="_blank"
						rel="noopener noreferrer"
						:class="$style.documentationLink"
						data-test-id="mcp-server-documentation-link"
					>
						<N8nText step="sm" :class="$style.documentationTitle">
							{{ i18n.baseText('mcpServers.server.header.documentation') }}
							<N8nIcon icon="arrow-up-right" size="small" />
						</N8nText>
						<N8nText step="xs" color="text-base">
							{{ i18n.baseText('mcpServers.server.header.documentation.description') }}
						</N8nText>
					</a>
				</template>
			</N8nHoverCard>
		</div>
	</header>
</template>

<style lang="scss" module>
.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--md);
	background-color: var(--background--surface);
	border-bottom: var(--border);
	flex-shrink: 0;
	height: var(--height--4xl);
}

.header .leftScroll {
	flex: 1 1 auto;
	min-width: 0;
	height: auto;
}

.left {
	display: flex;
	align-items: center;
	min-width: max-content;
	padding: var(--spacing--5xs);
}

.breadcrumbs {
	min-width: max-content;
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
	max-width: var(--spacing--5xl);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	line-height: var(--line-height--sm);
}

.switcherFooter {
	border-top: var(--border);
	padding: var(--spacing--3xs);
}

.right {
	margin-inline-start: auto;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	flex-shrink: 0;
	white-space: nowrap;
}

.headerActionsMenu {
	--n8n--dropdown-menu-width: var(--spacing--5xl);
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
