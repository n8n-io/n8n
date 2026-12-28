<script setup lang="ts">
import type { InstanceAiPrefillPayload, McpServerResponse } from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nButton,
	N8nEmptyState,
	N8nIcon,
	N8nTabs,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, ref, useId, watch } from 'vue';
import { onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';

import CreateMcpServerDialog from '../components/CreateMcpServerDialog.vue';
import McpServerConnectModal from '../components/McpServerConnectModal.vue';
import McpServerConnectionsTab from '../components/McpServerConnectionsTab.vue';
import McpServerContentsTab from '../components/McpServerContentsTab.vue';
import McpServerHeader, { type McpServerMenuAction } from '../components/McpServerHeader.vue';
import McpServerLogsTab from '../components/McpServerLogsTab.vue';
import McpServerPublishButton from '../components/McpServerPublishButton.vue';
import McpServerPublishDialog from '../components/McpServerPublishDialog.vue';
import McpServerVersionHistoryPanel from '../components/McpServerVersionHistoryPanel.vue';
import RenameMcpServerDialog from '../components/RenameMcpServerDialog.vue';
import { useCreateMcpServerDialog } from '../composables/useCreateMcpServerDialog';
import { useMcpServerConnections } from '../composables/useMcpServerConnections';
import { liveSlug, useMcpServerUrl } from '../composables/useMcpServerUrl';
import {
	checkMcpServerSlug,
	deleteMcpServer,
	getMcpServer,
	revertMcpServer,
	unpublishMcpServer,
	updateMcpServer,
} from '../mcp-servers.api';
import {
	MCP_SERVER_CONNECTIONS_VIEW,
	MCP_SERVER_LOGS_VIEW,
	MCP_SERVER_VIEW,
	MCP_SERVERS_LIST_VIEW,
} from '../mcp-servers.constants';
import { canOpenProjectRoute, getMcpServerPermissions } from '../mcp-servers.permissions';

const props = withDefaults(
	defineProps<{
		/** Rendered inside an Assistant preview tab: hides breadcrumbs and switches tabs locally. */
		artifactMode?: boolean;
		artifactProjectId?: string;
		artifactServerId?: string;
	}>(),
	{
		artifactMode: false,
		artifactProjectId: undefined,
		artifactServerId: undefined,
	},
);

const emit = defineEmits<{
	deleted: [serverId: string];
	/** The name of the loaded server: after each load, and after a rename. */
	nameChange: [name: string];
}>();

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const rootStore = useRootStore();
const telemetry = useTelemetry();
const toast = useToast();
const { serverUrl, copyServerUrl, copyShareLink } = useMcpServerUrl();
const createDialog = useCreateMcpServerDialog();
const latestFetch = useLatestFetch();
/** Publish state loads after a tool change: only the newest response sets it. */
const latestPublishStateFetch = useLatestFetch();
const assistant = capabilityRegistry.use(capabilities.createMcpServerAssistantHandoff)();

const projectId = computed(() =>
	props.artifactMode && props.artifactProjectId !== undefined
		? props.artifactProjectId
		: String(route.params.projectId),
);
const serverId = computed(() =>
	props.artifactMode && props.artifactServerId !== undefined
		? props.artifactServerId
		: String(route.params.serverId),
);
const permissions = computed(() => getMcpServerPermissions(projectId.value));
const connections = useMcpServerConnections(projectId, serverId);

// A move to a server in another project changes only the params, so `beforeEnter` does not run.
// In artifact mode the route is the route of the Assistant, not of this page.
onBeforeRouteUpdate((to) => props.artifactMode || canOpenProjectRoute(to, 'canRead'));
const canUseTestUrl = computed(
	() =>
		permissions.value.canUpdate ||
		(permissions.value.canPreviewAsMember && connections.data.value?.previewAccess === 'members'),
);
/** The Assistant changes the server, so a project viewer does not get it. Artifact mode is already in the Assistant. */
const canUseAssistant = computed(
	() => !props.artifactMode && assistant.available.value && permissions.value.canUpdate,
);

const server = ref<McpServerResponse | null>(null);
/** The share page omits broken tools, so Share waits for at least one working tool. */
const shareableToolCount = ref<number | null>(null);
const mustPublish = computed(() => server.value?.publishState.status === 'unpublished');
const canShare = computed(() => !mustPublish.value && (shareableToolCount.value ?? 0) > 0);
const canConnect = computed(() => mustPublish.value || canShare.value);
const shareDisabledReason = computed(() =>
	i18n.baseText(
		mustPublish.value ? 'mcpServers.actions.share.unpublished' : 'mcpServers.actions.share.noTools',
	),
);
const shareDisabledReasonId = useId();
const loading = ref(true);
const notFound = ref(false);
const renameOpen = ref(false);
const connectOpen = ref(false);
const renaming = ref(false);
const renameSlugConflict = ref<{ slug: string; reason: 'taken' | 'reserved' } | null>(null);
const deleteOpen = ref(false);
const deleting = ref(false);
const publishOpen = ref(false);
const pendingAction = ref<
	{ action: 'revert'; draftVersionId: string } | { action: 'unpublish' } | null
>(null);
// Keep the labels in place while the dialog closes.
const dialogAction = computed<'revert' | 'unpublish'>(
	(previous) => pendingAction.value?.action ?? previous ?? 'revert',
);
const submitting = ref(false);
const historyTab = ref<'versions' | 'timeline' | null>(null);

/**
 * Distinct non-blocked people who have at least one connection on this server.
 * `null` before connections load or when the latest load failed.
 */
const activePeopleCount = computed<number | null>(() => {
	if (connections.loadFailed.value) return null;
	const data = connections.data.value;
	if (!data) return null;
	const blocked = new Set(data.blocks.map((block) => block.userId));
	return new Set(
		data.connections
			.filter((connection) => !blocked.has(connection.userId))
			.map((connection) => connection.userId),
	).size;
});

const localTab = ref<string>(MCP_SERVER_VIEW);
/** A new value makes the Build tab load the server again. */
const contentsRefreshKey = ref(0);

const tabs = computed(() => [
	{ value: MCP_SERVER_VIEW, label: i18n.baseText('mcpServers.server.tabs.contents') },
	{
		value: MCP_SERVER_CONNECTIONS_VIEW,
		label:
			connections.rowCount.value === null
				? i18n.baseText('mcpServers.server.tabs.connections')
				: i18n.baseText('mcpServers.server.tabs.connectionsWithCount', {
						interpolate: { count: String(connections.rowCount.value) },
					}),
	},
	{ value: MCP_SERVER_LOGS_VIEW, label: i18n.baseText('mcpServers.server.tabs.logs') },
]);

const selectedTab = computed(() => {
	if (props.artifactMode) return localTab.value;
	if (route.name === MCP_SERVER_CONNECTIONS_VIEW) return MCP_SERVER_CONNECTIONS_VIEW;
	if (route.name === MCP_SERVER_LOGS_VIEW) return MCP_SERVER_LOGS_VIEW;
	return MCP_SERVER_VIEW;
});

const menuActions = computed(() => {
	const actions: Array<ActionDropdownItem<McpServerMenuAction>> = [];
	if (permissions.value.canUpdate) {
		actions.push({
			id: 'rename',
			label: i18n.baseText('mcpServers.actions.rename'),
			icon: 'pencil',
		});
	}
	actions.push(
		{
			id: 'copy-share-link',
			label: i18n.baseText('mcpServers.actions.copyShareLink'),
			icon: 'link',
			disabled: !canShare.value,
			tooltip: canShare.value ? undefined : shareDisabledReason.value,
		},
		{
			id: 'copy-url',
			label: i18n.baseText('mcpServers.actions.copyUrl'),
			icon: 'copy',
		},
	);
	if (permissions.value.canDelete) {
		actions.push({
			id: 'delete',
			label: i18n.baseText('mcpServers.actions.delete'),
			icon: 'trash-2',
			divided: true,
			variant: 'destructive',
		});
	}
	return actions;
});

/** Keeps a response only while the route still shows the server that it is for. */
function applyResponse(response: McpServerResponse) {
	if (response.id !== serverId.value) return;
	if (server.value?.slug !== response.slug) void connections.load();
	latestFetch.invalidate();
	server.value = response;
}

/** `silent` keeps the page in place while it loads, for a change from the Assistant. */
async function load({ silent = false } = {}) {
	const isLatest = latestFetch.next();
	// Another server: drop the old one and its dialogs, so no action reaches the wrong server.
	if (server.value?.id !== serverId.value) {
		server.value = null;
		shareableToolCount.value = null;
		renameOpen.value = false;
		renameSlugConflict.value = null;
		deleteOpen.value = false;
		connectOpen.value = false;
		publishOpen.value = false;
		pendingAction.value = null;
		historyTab.value = null;
	}
	if (!silent) loading.value = true;
	notFound.value = false;
	try {
		const response = await getMcpServer(rootStore.restApiContext, projectId.value, serverId.value);
		if (!isLatest()) return;
		server.value = response;
		shareableToolCount.value = response.tools.filter((tool) => tool.brokenReason === null).length;
	} catch (error) {
		if (!isLatest()) return;
		const missing = error instanceof ResponseError && error.httpStatusCode === 404;
		// A failed reload after an Assistant change keeps the page, and the panel, in place.
		if (!silent || missing) server.value = null;
		if (missing) {
			notFound.value = true;
		} else {
			toast.showError(error, i18n.baseText('mcpServers.server.load.error'));
		}
	}
	loading.value = false;
}

watch(
	[projectId, serverId],
	async () => {
		connections.data.value = null;
		await load();
		// A server that did not load has no connections, and their load would show a second error.
		if (server.value) await connections.load();
	},
	{ immediate: true },
);

watch(serverId, () => {
	localTab.value = MCP_SERVER_VIEW;
});

watch(
	() => server.value?.name,
	(name) => {
		if (name) emit('nameChange', name);
	},
);

async function openAssistant(prefill?: InstanceAiPrefillPayload) {
	if (!server.value) return;
	telemetry.track(
		TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_OPENED_ASSISTANT_ON_CUSTOM_MCP_SERVER_PAGE,
		{ server_id: server.value.id },
	);
	await assistant.openServer({
		serverId: server.value.id,
		projectId: server.value.projectId,
		serverName: server.value.name,
		...(prefill ? { prefill } : {}),
	});
}

async function onBuildWithAssistant() {
	if (!server.value) return;
	await openAssistant({
		text: i18n.baseText('mcpServers.assistant.build.prompt', {
			interpolate: { name: server.value.name },
		}),
		prefillType: 'mcp_server_build_prompt',
	});
}

/** Reloads the server, its tools, and its connections in place after an Assistant change. */
async function refresh() {
	const name = server.value?.name ?? '';
	await load({ silent: true });
	if (notFound.value) {
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('mcpServers.delete.success', { interpolate: { name } }),
		});
		if (props.artifactMode) {
			emit('deleted', serverId.value);
		} else {
			await router.push({ name: MCP_SERVERS_LIST_VIEW });
		}
		return;
	}
	contentsRefreshKey.value++;
	await connections.load();
}

async function onSelectTab(tab: string) {
	// People connect at any time, so the tab shows the list as it is now.
	if (tab === MCP_SERVER_CONNECTIONS_VIEW) void connections.load();
	if (props.artifactMode) {
		localTab.value = tab;
		return;
	}
	await router.push({ name: tab, params: route.params });
}

function openRename() {
	renameSlugConflict.value = null;
	renameOpen.value = true;
	void connections.load();
}

function onMenu(action: McpServerMenuAction) {
	if (action === 'rename') openRename();
	if (action === 'copy-share-link' && server.value && canShare.value) {
		void copyShareLink(server.value, 'server_menu');
	}
	if (action === 'copy-url' && server.value) void copyServerUrl(server.value, 'server_menu');
	if (action === 'delete') deleteOpen.value = true;
}

async function onSwitchServer(nextServerId: string) {
	if (!nextServerId || nextServerId === serverId.value) return;
	await router.push({
		name: MCP_SERVER_VIEW,
		params: { projectId: projectId.value, serverId: nextServerId },
	});
}

/** A double-click on the title opens the rename dialog. The title has no inline edit. */
function onTitleDoubleClick() {
	if (!permissions.value.canUpdate) return;
	// The double-click also selects a word of the title. The dialog replaces that selection.
	window.getSelection()?.removeAllRanges();
	openRename();
}

async function onRename(changes: { name?: string; slug?: string; expectedSlug?: string }) {
	const current = server.value;
	if (!current) return;
	renaming.value = true;
	renameSlugConflict.value = null;
	try {
		const updated = await updateMcpServer(
			rootStore.restApiContext,
			current.projectId,
			current.id,
			changes,
		);
		applyResponse(updated);
		// The Build tab holds its own copy of the server, and its "Server URL" panel shows the slug.
		if (changes.slug) contentsRefreshKey.value++;
		renameOpen.value = false;
		toast.showMessage({
			type: 'success',
			title: i18n.baseText(
				changes.slug ? 'mcpServers.rename.urlSuccess' : 'mcpServers.rename.success',
			),
		});
	} catch (error) {
		if (changes.slug && error instanceof ResponseError && error.httpStatusCode === 409) {
			const result = await checkMcpServerSlug(
				rootStore.restApiContext,
				current.projectId,
				changes.slug,
				current.id,
			).catch(() => null);
			if (result && !result.available) {
				if (server.value?.id === current.id && renameOpen.value) {
					renameSlugConflict.value = { slug: changes.slug, reason: result.reason ?? 'taken' };
				}
			} else {
				toast.showError(error, i18n.baseText('mcpServers.rename.error'));
			}
		} else {
			toast.showError(error, i18n.baseText('mcpServers.rename.error'));
		}
	} finally {
		renaming.value = false;
	}
}

async function onDelete() {
	const current = server.value;
	if (!current) return;
	deleting.value = true;
	const { name } = current;
	try {
		await deleteMcpServer(rootStore.restApiContext, current.projectId, current.id);
		deleteOpen.value = false;
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('mcpServers.delete.success', { interpolate: { name } }),
		});
		if (props.artifactMode) {
			emit('deleted', current.id);
		} else {
			await router.push({ name: MCP_SERVERS_LIST_VIEW });
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.delete.error'));
	} finally {
		deleting.value = false;
	}
}

/**
 * A tool add, edit, or remove moves the draft. The response of a tool change has no publish
 * state, so the page loads the server again for it.
 */
async function onDraftChanged() {
	const current = server.value;
	if (!current) return;
	const isLatest = latestPublishStateFetch.next();
	try {
		const next = await getMcpServer(rootStore.restApiContext, current.projectId, current.id);
		if (!isLatest() || server.value?.id !== next.id) return;
		server.value = {
			...server.value,
			draftVersionId: next.draftVersionId,
			publishState: next.publishState,
		};
	} catch {
		// The button keeps the last known state. The next load or save sets it again.
	}
}

function onRestored(restored: McpServerResponse) {
	latestPublishStateFetch.invalidate();
	applyResponse(restored);
	historyTab.value = null;
	contentsRefreshKey.value++;
	// Outside Build, no contents tab loads the restored tools to update Share.
	if (selectedTab.value !== MCP_SERVER_VIEW) void load({ silent: true });
	toast.showMessage({ type: 'success', title: i18n.baseText('mcpServers.history.restoreSuccess') });
}

function applyPublishState(updated: McpServerResponse) {
	latestPublishStateFetch.invalidate();
	applyResponse(updated);
	// Reload the tools and their change indicators in the Build tab.
	contentsRefreshKey.value++;
}

function onPublished(published: McpServerResponse) {
	applyPublishState(published);
	toast.showMessage({
		type: 'success',
		title: i18n.baseText('mcpServers.publish.success', {
			interpolate: { version: String(published.publishState.publishedVersionNumber ?? '') },
		}),
	});
}

async function confirmAction() {
	const current = server.value;
	const pending = pendingAction.value;
	if (!current || !pending || submitting.value || !permissions.value.canPublish) return;
	submitting.value = true;
	try {
		const updated =
			pending.action === 'revert'
				? await revertMcpServer(
						rootStore.restApiContext,
						current.projectId,
						current.id,
						pending.draftVersionId,
					)
				: await unpublishMcpServer(rootStore.restApiContext, current.projectId, current.id);
		if (pendingAction.value !== pending) return;
		applyPublishState(updated);
		pendingAction.value = null;
		// Outside Build, no tools-changed event updates Share after a revert.
		if (pending.action === 'revert' && selectedTab.value !== MCP_SERVER_VIEW) {
			void load({ silent: true });
		}
		toast.showMessage({
			type: 'success',
			title: i18n.baseText(`mcpServers.${pending.action}.success`),
		});
	} catch (error) {
		if (pendingAction.value !== pending) return;
		toast.showError(error, i18n.baseText(`mcpServers.${pending.action}.error`));
	} finally {
		submitting.value = false;
	}
}

defineExpose({ refresh });
</script>

<template>
	<section :class="$style.editorColumn" data-test-id="mcp-server-page">
		<McpServerHeader
			v-if="server"
			:server="server"
			:project-id="projectId"
			:menu-actions="menuActions"
			:can-list="permissions.canList"
			:can-create="permissions.canCreate"
			:artifact-mode="props.artifactMode"
			@menu-select="onMenu"
			@switch-server="onSwitchServer"
			@create-server="createDialog.open(projectId)"
		/>
		<div :class="$style.panelArea">
			<div v-if="loading && !server" :class="$style.panelAreaContainer">
				<N8nLoading :rows="3" />
			</div>
			<div v-else-if="notFound" :class="$style.panelAreaContainer">
				<N8nEmptyState
					:icon="{ type: 'icon', value: 'mcp' }"
					:heading="i18n.baseText('mcpServers.server.notFound.heading')"
					:description="i18n.baseText('mcpServers.server.notFound.description')"
					:button-text="
						props.artifactMode ? undefined : i18n.baseText('mcpServers.server.notFound.button')
					"
					data-test-id="mcp-server-not-found"
					@click:button="router.push({ name: MCP_SERVERS_LIST_VIEW })"
				/>
			</div>
			<template v-else-if="server">
				<div :class="$style.identityHeaderRow" data-test-id="mcp-server-identity-header">
					<div :class="$style.identityHeader">
						<div :class="$style.identityContent">
							<div :class="$style.serverIcon" aria-hidden="true" data-test-id="mcp-server-icon">
								<N8nIcon icon="mcp" :size="24" />
							</div>
							<N8nText
								tag="h1"
								step="2xl"
								bold
								color="text-dark"
								:class="$style.name"
								data-test-id="mcp-server-name"
								@dblclick="onTitleDoubleClick"
							>
								{{ server.name }}
							</N8nText>
						</div>
						<div :class="$style.identityActions" data-test-id="mcp-server-identity-actions">
							<N8nButton
								v-if="canUseAssistant"
								variant="outline"
								size="small"
								icon="n8n-assistant"
								:label="i18n.baseText('mcpServers.assistant.open')"
								data-test-id="mcp-server-assistant-button"
								data-attr="mcp-server-assistant-button"
								@click="openAssistant()"
							/>
							<N8nTooltip
								as-child
								:disabled="canConnect"
								:content="i18n.baseText('mcpServers.actions.share.noTools')"
							>
								<N8nButton
									variant="outline"
									size="small"
									icon="plug"
									:label="i18n.baseText('mcpServers.actions.connect')"
									:disabled="!canConnect"
									focusable-when-disabled
									:aria-describedby="!canConnect ? shareDisabledReasonId : undefined"
									data-test-id="mcp-server-connect-button"
									data-attr="mcp-server-connect-button"
									@click="connectOpen = true"
								/>
							</N8nTooltip>
							<N8nTooltip as-child :disabled="canShare" :content="shareDisabledReason">
								<N8nButton
									variant="outline"
									size="small"
									icon="share"
									:label="i18n.baseText('mcpServers.actions.share')"
									:disabled="!canShare"
									focusable-when-disabled
									:aria-describedby="!canShare ? shareDisabledReasonId : undefined"
									data-test-id="mcp-server-share-button"
									data-attr="mcp-server-share-button"
									@click="copyShareLink(server, 'server_page')"
								/>
							</N8nTooltip>
							<N8nVisuallyHidden v-if="!canShare" :id="shareDisabledReasonId">
								{{ shareDisabledReason }}
							</N8nVisuallyHidden>
							<McpServerPublishButton
								:publish-state="server.publishState"
								:can-publish="permissions.canPublish"
								:publishing="submitting"
								@publish="publishOpen = true"
								@revert="
									pendingAction = { action: 'revert', draftVersionId: server.draftVersionId }
								"
								@unpublish="pendingAction = { action: 'unpublish' }"
								@history="historyTab = $event"
							/>
						</div>
					</div>
				</div>

				<div :class="$style.tabsRow">
					<div :class="$style.tabsRule">
						<N8nTabs
							:model-value="selectedTab"
							:options="tabs"
							:class="$style.tabs"
							show-border
							data-test-id="mcp-server-tabs"
							@update:model-value="onSelectTab"
						/>
					</div>
				</div>

				<div :class="$style.panelAreaContainer">
					<McpServerContentsTab
						v-if="selectedTab === MCP_SERVER_VIEW"
						:key="serverId"
						:project-id="projectId"
						:server-id="serverId"
						:can-use-test-url="canUseTestUrl"
						:assistant-available="canUseAssistant"
						:refresh-key="contentsRefreshKey"
						@build-with-assistant="onBuildWithAssistant"
						@server-updated="applyResponse"
						@tools-changed="shareableToolCount = $event"
						@draft-changed="onDraftChanged"
					/>
					<McpServerConnectionsTab
						v-else-if="selectedTab === MCP_SERVER_CONNECTIONS_VIEW"
						:server="server"
						:connections="connections.data.value"
						:loading="connections.loading.value"
						:load-failed="connections.loadFailed.value"
						:can-share="canShare"
						@changed="connections.load"
						@connect="connectOpen = true"
					/>
					<McpServerLogsTab v-else :server="server" />
				</div>

				<McpServerConnectModal
					v-model:open="connectOpen"
					:server="server"
					:can-use-test-url="canUseTestUrl"
				/>
				<McpServerPublishDialog
					v-model:open="publishOpen"
					:project-id="server.projectId"
					:server-id="server.id"
					@published="onPublished"
				/>
				<N8nAlertDialog
					:open="pendingAction !== null"
					:title="i18n.baseText(`mcpServers.${dialogAction}.title`)"
					:description="i18n.baseText(`mcpServers.${dialogAction}.description`)"
					:action-label="i18n.baseText(`mcpServers.publish.menu.${dialogAction}`)"
					:cancel-label="i18n.baseText('generic.cancel')"
					action-variant="destructive"
					:loading="submitting"
					@update:open="!$event && !submitting && (pendingAction = null)"
					@action="confirmAction"
				/>
				<RenameMcpServerDialog
					v-model:open="renameOpen"
					v-model:slug-conflict="renameSlugConflict"
					:project-id="server.projectId"
					:server-id="server.id"
					:name="server.name"
					:slug="server.slug"
					:active-people-count="activePeopleCount"
					:connections-loading="connections.loading.value"
					:saving="renaming"
					@rename="onRename"
				/>
				<N8nAlertDialog
					:open="deleteOpen"
					:title="i18n.baseText('mcpServers.delete.title', { interpolate: { name: server.name } })"
					:description="
						i18n.baseText('mcpServers.delete.description', {
							interpolate: { url: serverUrl(liveSlug(server)) },
						})
					"
					:action-label="i18n.baseText('mcpServers.delete.confirm')"
					:cancel-label="i18n.baseText('generic.cancel')"
					action-variant="destructive"
					:loading="deleting"
					@update:open="!deleting && (deleteOpen = $event)"
					@action="onDelete"
					@cancel="!deleting && (deleteOpen = false)"
				/>
			</template>
		</div>
		<McpServerVersionHistoryPanel
			v-if="server && historyTab"
			v-model:tab="historyTab"
			:server="server"
			:can-update="permissions.canUpdate"
			@close="historyTab = null"
			@restored="onRestored"
		/>
		<CreateMcpServerDialog v-if="!props.artifactMode" />
	</section>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/breakpoints';
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

.editorColumn {
	position: relative;
	display: flex;
	flex: 1;
	flex-direction: column;
	width: 100%;
	height: 100%;
	min-width: 0;
	min-height: 0;
	background-color: light-dark(var(--background--surface), var(--background));
	container: mcp-server-editor / inline-size;
}

.panelArea {
	--mcp-server--content-max-width: 56rem;
	--mcp-server--content-padding-inline: var(--spacing--2xl);

	position: relative;
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	overflow: auto;
	scrollbar-gutter: stable;
	@include scrollbar-mixins.hoverable-scroll-bar;
}

@container mcp-server-editor (max-width: 40rem) {
	.panelArea {
		--mcp-server--content-padding-inline: var(--spacing--sm);
	}
}

.identityHeaderRow {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	width: 100%;
}

.identityHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	flex-wrap: wrap;
	box-sizing: border-box;
	width: 100%;
	max-width: var(--mcp-server--content-max-width);
	margin: 0 auto;
	padding: var(--spacing--2xl) var(--mcp-server--content-padding-inline) var(--spacing--xl);
}

.identityContent {
	display: flex;
	align-items: center;
	gap: var(--spacing--md);
	flex: 1 1 var(--spacing--5xl);
	min-width: 0;
}

.serverIcon {
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: var(--height--3xl);
	height: var(--height--3xl);
	border-radius: var(--radius--lg);
	border: var(--border);
	background-color: var(--background--subtle);
	color: var(--text-color);
}

.name {
	user-select: none;
	overflow-wrap: anywhere;
}

.identityActions {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.tabsRow {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	width: 100%;
}

.tabsRule {
	box-sizing: border-box;
	width: 100%;
	max-width: var(--mcp-server--content-max-width);
	margin: 0 auto;
	padding: 0 var(--mcp-server--content-padding-inline);
}

.tabs {
	width: 100%;
}

.panelAreaContainer {
	position: relative;
	display: flex;
	flex-direction: column;
	flex: 1 0 auto;
	box-sizing: border-box;
	max-width: var(--mcp-server--content-max-width);
	width: 100%;
	padding: var(--spacing--lg) var(--mcp-server--content-padding-inline);
	margin: 0 auto;
}

@include breakpoints.breakpoint('xs-only') {
	.identityHeader {
		align-items: flex-start;
		flex-direction: column;
	}
}
</style>
