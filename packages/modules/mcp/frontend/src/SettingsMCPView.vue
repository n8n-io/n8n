<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import {
	capabilities,
	capabilityRegistry,
	type McpPreferencesEntryPoint,
} from '@n8n/frontend-module-sdk';
import {
	MCP_GATEWAY_CREDITS_ACCESS,
	type McpGatewayCreditsAccess,
	type OAuthClientResponseDto,
} from '@n8n/api-types';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogClose,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nInputNumber,
	N8nNotice,
	N8nSelect2,
	N8nSettingsLayout,
	N8nSettingsEnableRow,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowConfigure,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';

import { useDebounce } from '@n8n/composables/useDebounce';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useToast } from '@n8n/composables/useToast';
import MCPEmptyState from './components/MCPEmptyState.vue';
import McpAllowedCallbackUrlsDialog from './components/McpAllowedCallbackUrlsDialog.vue';
import McpConnectClientDialog from './components/McpConnectClientDialog.vue';
import McpGatewayCreditsRedirectUrisDialog from './components/McpGatewayCreditsRedirectUrisDialog.vue';
import McpConnectedClientRow from './components/McpConnectedClientRow.vue';
import McpPreferencesBanner from './components/McpPreferencesBanner.vue';
import McpStatusControl from './components/McpStatusControl.vue';
import OAuthClientDetailsModal from './components/OAuthClientDetailsModal.vue';
import RevokeOAuthClientConfirmModal from './components/RevokeOAuthClientConfirmModal.vue';
import { useMcp } from './composables/useMcp';
import { useOAuthClientRevoke } from './composables/useOAuthClientRevoke';
import {
	MCP_AGENTS_VIEW,
	MCP_CLIENTS_VIEW,
	MCP_DOCS_PAGE_URL,
	MCP_WORKFLOWS_VIEW,
	UNKNOWN_COUNT_VALUE,
} from './mcp.constants';
import { useMCPStore } from './mcp.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRBACStore } from '@n8n/stores/rbac.store';

const i18n = useI18n();
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
const discoverySettings = capabilityRegistry.tryUse(capabilities.mcpDiscoverySettings);
const discoveryOverrides = computed(() => discoverySettings?.overrides());
const connectHintDismissed = ref(false);
// EOF Experiment cleanup
const toast = useToast();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});
const mcp = useMcp();
const router = useRouter();

const mcpStore = useMCPStore();
const settingsStore = useSettingsStore();
const rbacStore = useRBACStore();
const exposeAllOffer = capabilityRegistry.tryUse(capabilities.mcpExposeAllOffer);
const isExposeAllOfferEnabled = computed(() => exposeAllOffer?.isEnabled() ?? false);

const agentsEnabled = computed(() => settingsStore.isAgentsEnabled);

const mcpStatusLoading = ref(false);
const showDisableDialog = ref(false);
const isLoadingClients = ref(true);

const canManageMcpInstance = computed(() => rbacStore.hasScope('mcp:manage'));
const canToggleMCP = computed(() => canManageMcpInstance.value && !mcpStore.mcpManagedByEnv);

const exposedWorkflowsCount = ref<number | null>(null);
const autoExposeSaving = ref(false);
const showCallbackUrlsDialog = ref(false);
const savingCallbackUrls = ref(false);

const preferencesSaving = ref(false);
const globalPreferencesEnabled = computed(
	() => settingsStore.settings.aiPreferences?.enabled === true,
);

const preferencesEntryPoints = capabilityRegistry.tryUse(capabilities.mcpPreferencesEntryPoints);
const preferencesEntryPoint = computed(() => preferencesEntryPoints?.entryPoint());
const isPreferencesBannerDismissed = computed(
	() => preferencesEntryPoints?.isBannerDismissed() ?? false,
);
const preferenceCount = ref<number>();

const isBannerArmActive = computed(
	() => preferencesEntryPoint.value === 'banner' && !isPreferencesBannerDismissed.value,
);

const needsPreferenceCount = computed(
	() => preferencesEntryPoint.value === 'connection_row' || isBannerArmActive.value,
);

const showPreferencesBanner = computed(
	() => isBannerArmActive.value && preferenceCount.value === 0,
);

const showPreferencesConnectionRow = computed(
	() => preferencesEntryPoint.value === 'connection_row' && preferenceCount.value !== undefined,
);

const connectionRowDescription = computed(() =>
	i18n.baseText('settings.mcp.preferencesEntry.connectionRow.description', {
		adjustToNumber: preferenceCount.value,
		interpolate: { count: String(preferenceCount.value) },
	}),
);

const connectionRowButtonLabel = computed(() =>
	preferenceCount.value
		? i18n.baseText('settings.mcp.preferencesEntry.connectionRow.button')
		: i18n.baseText('settings.mcp.preferencesEntry.connectionRow.button.empty'),
);

const openPreferences = (source: McpPreferencesEntryPoint) => {
	if (!preferencesEntryPoints) return;
	preferencesEntryPoints.trackEntryPointClicked(source);
	void router.push({ name: VIEWS.SETTINGS_CONTEXT_PREFERENCES });
};

const loadPreferenceCount = async () => {
	try {
		preferenceCount.value = await preferencesEntryPoints?.fetchPreferenceCount();
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.context.preferences.error.load'));
	}
};

watchEffect(() => preferencesEntryPoints?.trackExposure());

watch(
	needsPreferenceCount,
	(needed) => {
		if (needed) void loadPreferenceCount();
	},
	{ immediate: true },
);

const onTogglePreferences = async (enabled: boolean) => {
	preferencesSaving.value = true;
	try {
		await mcpStore.setPreferencesEnabled(enabled);
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.preferences.error.title'));
	} finally {
		preferencesSaving.value = false;
	}
};

const onAutoExposeSwitchUpdate = (value: string | number | boolean) => {
	void onToggleAutoExpose(value === true);
};

const onToggleAutoExpose = async (value: boolean) => {
	autoExposeSaving.value = true;
	try {
		const updated = await mcpStore.setAutoExposeNewWorkflows(value);
		mcp.trackAutoExposeToggled({ enabled: updated, source: 'settings' });
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.autoExpose.error.title'));
	} finally {
		autoExposeSaving.value = false;
	}
};

// The settings response tells whether Gateway credits are on for this instance.
// The server also requires `mcp:gatewayCredits` to change these settings.
const showGatewayCreditsSection = computed(
	() =>
		canManageMcpInstance.value &&
		rbacStore.hasScope('mcp:gatewayCredits') &&
		mcpStore.gatewayCreditsAvailable,
);
const gatewayCreditsSaving = ref(false);

const loadGatewayCreditsAllowedRedirectUris = async () => {
	try {
		await mcpStore.fetchGatewayCreditsAllowedRedirectUris();
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.allowedRedirectUris.error.loading'));
	}
};

// The allowlist is not in the module settings, so load it when the section shows.
watch(
	() => showGatewayCreditsSection.value && mcpStore.mcpAccessEnabled,
	async (show) => {
		if (show) await loadGatewayCreditsAllowedRedirectUris();
	},
	{ immediate: true },
);
const gatewayCreditsDisabled = computed(() => mcpStore.mcpManagedByEnv);

const GATEWAY_CREDITS_ACCESS_LABEL_KEYS = {
	off: 'settings.mcp.gatewayCredits.access.option.off',
	admins: 'settings.mcp.gatewayCredits.access.option.admins',
	everyone: 'settings.mcp.gatewayCredits.access.option.everyone',
} as const satisfies Record<McpGatewayCreditsAccess, string>;

const gatewayCreditsAccessItems = computed(() =>
	MCP_GATEWAY_CREDITS_ACCESS.map((value) => ({
		value,
		label: i18n.baseText(GATEWAY_CREDITS_ACCESS_LABEL_KEYS[value]),
	})),
);

const isGatewayCreditsAccess = (value: unknown): value is McpGatewayCreditsAccess =>
	MCP_GATEWAY_CREDITS_ACCESS.some((access) => access === value);

const onGatewayCreditsAccessUpdate = async (value: string | number | undefined) => {
	if (!isGatewayCreditsAccess(value) || value === mcpStore.gatewayCreditsAccess) return;
	gatewayCreditsSaving.value = true;
	try {
		await mcpStore.setGatewayCreditsAccess(value);
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.gatewayCredits.error.title'));
	} finally {
		gatewayCreditsSaving.value = false;
	}
};

// The input shows this value while a save waits, so a step click does not jump back.
const gatewayCreditsDailyLimitDraft = ref(mcpStore.gatewayCreditsDailyLimitUsd);
watch(
	() => mcpStore.gatewayCreditsDailyLimitUsd,
	(limit) => {
		gatewayCreditsDailyLimitDraft.value = limit;
	},
);

// No early return when the value equals the store: the store still holds the old value while
// an earlier save is in flight, so the last value the admin entered must always be sent.
const saveGatewayCreditsDailyLimit = async (limitUsd: number) => {
	try {
		await mcpStore.setGatewayCreditsDailyLimitUsd(limitUsd);
	} catch (error) {
		gatewayCreditsDailyLimitDraft.value = mcpStore.gatewayCreditsDailyLimitUsd;
		toast.showError(error, i18n.baseText('settings.mcp.gatewayCredits.error.title'));
	}
};

// Each step click changes the value, so wait for the last change before the save.
const { debounce } = useDebounce();
const saveGatewayCreditsDailyLimitDebounced = debounce(saveGatewayCreditsDailyLimit, {
	debounceTime: DEBOUNCE_TIME.API.RESOURCE_SEARCH,
	trailing: true,
});

const onGatewayCreditsDailyLimitUpdate = (value: number) => {
	// The field is empty when the value is not a number. Keep the saved limit then.
	if (!Number.isFinite(value)) return;
	// The server accepts whole cents only.
	const limitUsd = Math.round(value * 100) / 100;
	gatewayCreditsDailyLimitDraft.value = limitUsd;
	void saveGatewayCreditsDailyLimitDebounced(limitUsd);
};

const showGatewayCreditsRedirectUrisDialog = ref(false);
const savingGatewayCreditsRedirectUris = ref(false);

const gatewayCreditsRedirectUrisValue = computed(() => {
	if (!mcpStore.gatewayCreditsAllowedRedirectUrisLoaded) return '';
	const count = mcpStore.gatewayCreditsAllowedRedirectUris.length;
	return count === 0
		? i18n.baseText('settings.mcp.gatewayCredits.redirectUris.value.none')
		: i18n.baseText('settings.mcp.gatewayCredits.redirectUris.value.count', {
				adjustToNumber: count,
				interpolate: { count: String(count) },
			});
});

// Opens only after the saved list loaded: a save replaces the whole list on the server.
// When the load failed, a click loads it again.
const openGatewayCreditsRedirectUrisDialog = async () => {
	if (gatewayCreditsDisabled.value) return;
	if (!mcpStore.gatewayCreditsAllowedRedirectUrisLoaded)
		await loadGatewayCreditsAllowedRedirectUris();
	if (!mcpStore.gatewayCreditsAllowedRedirectUrisLoaded) return;
	showGatewayCreditsRedirectUrisDialog.value = true;
};

const onSaveGatewayCreditsRedirectUris = async (uris: string[]) => {
	savingGatewayCreditsRedirectUris.value = true;
	try {
		await mcpStore.setGatewayCreditsAllowedRedirectUris(uris);
		showGatewayCreditsRedirectUrisDialog.value = false;
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('settings.mcp.gatewayCredits.redirectUris.success'),
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.gatewayCredits.error.title'));
	} finally {
		savingGatewayCreditsRedirectUris.value = false;
	}
};

const showInstanceCapacityNotice = computed(
	() => canManageMcpInstance.value && mcpStore.instanceClientStats?.atCapacity === true,
);

const instanceCapacityNoticeContent = computed(() => {
	const stats = mcpStore.instanceClientStats;
	if (!stats) return '';
	return i18n.baseText('settings.mcp.instanceCapacity.warning', {
		interpolate: { count: String(stats.count), limit: String(stats.limit) },
	});
});

const workflowsExposedValue = computed(() =>
	exposedWorkflowsCount.value === null
		? UNKNOWN_COUNT_VALUE
		: i18n.baseText('settings.mcp.workflowsExposed.count', {
				adjustToNumber: exposedWorkflowsCount.value,
				interpolate: { count: String(exposedWorkflowsCount.value) },
			}),
);

const exposedAgentsCount = ref<number | null>(null);

const agentsExposedValue = computed(() =>
	exposedAgentsCount.value === null
		? UNKNOWN_COUNT_VALUE
		: i18n.baseText('settings.mcp.agentsExposed.count', {
				adjustToNumber: exposedAgentsCount.value,
				interpolate: { count: String(exposedAgentsCount.value) },
			}),
);

const callbackUrlsValue = computed(() =>
	mcpStore.allowedRedirectUris.length === 0
		? i18n.baseText('settings.mcp.callbackUrls.value.all')
		: i18n.baseText('settings.mcp.callbackUrls.value.count', {
				adjustToNumber: mcpStore.allowedRedirectUris.length,
				interpolate: { count: String(mcpStore.allowedRedirectUris.length) },
			}),
);

const fetchExposedWorkflowsCount = async () => {
	try {
		const response = await mcpStore.fetchWorkflowsAvailableForMCP(1, 1);
		exposedWorkflowsCount.value = response.count;
	} catch (error) {
		toast.showError(error, i18n.baseText('workflows.list.error.fetching'));
	}
};

const fetchExposedAgentsCount = async () => {
	if (!agentsEnabled.value) return;
	try {
		const response = await mcpStore.fetchAgentsAvailableForMCP(1, 1);
		exposedAgentsCount.value = response.count;
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.agents.list.error.fetching'));
	}
};

const onToggleMCPAccess = async (enabled: boolean) => {
	try {
		mcpStatusLoading.value = true;
		const updated = await mcpStore.setMcpAccessEnabled(enabled);
		if (updated) {
			await Promise.all([
				fetchExposedWorkflowsCount(),
				fetchExposedAgentsCount(),
				fetchConnectedClientsPreview(),
			]);
		}
		mcp.trackUserToggledMcpAccess(enabled);
		if (enabled && updated) {
			// Best-effort expose-all offer for enrolled users; enabling MCP no longer
			// auto-opens the connect dialog (the user connects a client when ready).
			void exposeAllOffer?.offer(async () => {
				await Promise.all([fetchExposedWorkflowsCount(), fetchExposedAgentsCount()]);
			});
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.toggle.error'));
	} finally {
		mcpStatusLoading.value = false;
	}
};

const onConfirmDisable = async () => {
	showDisableDialog.value = false;
	await onToggleMCPAccess(false);
};

/**
 * Loads the user's own first clients for the inline preview, along with the
 * totals the "N clients have access" count renders. Only the user's own clients
 * are previewed here; other users' clients stay behind the clients page, which
 * gates them by permission.
 */
const fetchConnectedClientsPreview = async () => {
	isLoadingClients.value = true;
	try {
		await mcpStore.fetchOAuthClientsPreview();
		isLoadingClients.value = false;
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.error.fetching.oAuthClients'));
	}
};

const previewClients = computed(() => mcpStore.oauthClientsPreview);

/** Instance-wide count when the user can see it, own count otherwise. */
const connectedClientsTotal = computed(
	() => mcpStore.oauthClientTotals.all ?? mcpStore.oauthClientTotals.mine,
);

// The "View all" row is the section's only content while clients load or when the
// user has none. Next to a preview it only earns its place when more clients exist
// than the preview shows (more of the user's own, or other users' for managers).
const showViewAllRow = computed(
	() =>
		previewClients.value.length === 0 || connectedClientsTotal.value > previewClients.value.length,
);

const onConnectClient = () => {
	mcp.trackConnectClientClicked('settings');
	mcpStore.openConnectPopover();
};

const openClientsView = () => {
	// The preview is the user's own clients, so "View all" continues into that list.
	// With none of their own to land on, a manager goes straight to everyone's.
	const { mine, all } = mcpStore.oauthClientTotals;
	const tab = mine === 0 && (all ?? 0) > 0 ? 'all' : 'mine';
	void router.push({ name: MCP_CLIENTS_VIEW, query: { tab } });
};

const detailsClient = ref<OAuthClientResponseDto | null>(null);
const detailsOpen = ref(false);

const openClientDetails = (client: OAuthClientResponseDto) => {
	detailsClient.value = client;
	detailsOpen.value = true;
};

const { revokeClient, revoking, isRevokingForOther, requestRevoke, cancelRevoke, confirmRevoke } =
	useOAuthClientRevoke({ refreshList: false, onRevoked: fetchConnectedClientsPreview });

const openWorkflowsView = () => {
	void router.push({ name: MCP_WORKFLOWS_VIEW });
};

const openAgentsView = () => {
	void router.push({ name: MCP_AGENTS_VIEW });
};

const loadRedirectUris = async () => {
	try {
		await mcpStore.fetchAllowedRedirectUris();
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.allowedRedirectUris.error.loading'));
	}
};

const onSaveCallbackUrls = async (uris: string[]) => {
	try {
		savingCallbackUrls.value = true;
		await mcpStore.setAllowedRedirectUris(uris);
		showCallbackUrlsDialog.value = false;
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('settings.mcp.allowedRedirectUris.success'),
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.allowedRedirectUris.error.saving'));
	} finally {
		savingCallbackUrls.value = false;
	}
};

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.mcp'));
	if (!mcpStore.mcpAccessEnabled) {
		return;
	}
	const fetches: Array<Promise<unknown>> = [
		fetchExposedWorkflowsCount(),
		fetchExposedAgentsCount(),
		fetchConnectedClientsPreview(),
	];
	if (canManageMcpInstance.value) {
		fetches.push(loadRedirectUris());
		fetches.push(mcpStore.getInstanceClientStats());
	}
	await Promise.all(fetches);
});

// The preview is per-user data; don't let it outlive the page (a soft-redirect
// logout keeps the store), so the next visit starts from the loading state.
onBeforeUnmount(() => {
	// Send a limit change that still waits, so it is not lost when the user leaves.
	void saveGatewayCreditsDailyLimitDebounced.flush();
	mcpStore.clearOAuthClientsPreview();
});
</script>

<template>
	<N8nSettingsLayout :class="$style.layout">
		<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users): keep the header; use the description fallback and remove docs-leading-text. Keep the translated docs-label. -->
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.mcp.page.title')"
			:description="
				discoveryOverrides?.description ?? i18n.baseText('settings.mcp.page.description')
			"
			:docs-leading-text="discoveryOverrides?.docsLeadingText"
			:docs-url="MCP_DOCS_PAGE_URL"
			:docs-label="i18n.baseText('settings.mcp.page.docsLabel')"
			data-test-id="mcp-settings-header"
		/>

		<MCPEmptyState
			v-if="!mcpStore.mcpAccessEnabled"
			:disabled="!canToggleMCP"
			:loading="mcpStatusLoading"
			:managed-by-env="mcpStore.mcpManagedByEnv"
			@turn-on-mcp="onToggleMCPAccess(true)"
		/>

		<template v-else>
			<N8nNotice
				v-if="showInstanceCapacityNotice"
				theme="warning"
				data-test-id="mcp-instance-capacity-notice"
				:content="instanceCapacityNoticeContent"
			/>

			<McpPreferencesBanner
				v-if="showPreferencesBanner"
				@open="openPreferences('banner')"
				@dismiss="preferencesEntryPoints?.dismissBanner()"
			/>

			<N8nSettingsSection
				:title="i18n.baseText('settings.mcp.connectionDetails.title')"
				data-test-id="mcp-enabled-section"
			>
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.status.title')"
						:description="i18n.baseText('settings.mcp.status.description')"
					>
						<template #action>
							<McpStatusControl
								:disabled="!canToggleMCP"
								:loading="mcpStatusLoading"
								:managed-by-env="mcpStore.mcpManagedByEnv"
								@disable="showDisableDialog = true"
							/>
						</template>
					</N8nSettingsRow>
					<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users): keep the row and button; use title/description fallbacks, unwrap connectHint, and restore variant="outline". -->
					<N8nSettingsRow
						:title="
							discoveryOverrides?.clientTitle ?? i18n.baseText('settings.mcp.yourClient.title')
						"
						:description="
							discoveryOverrides?.clientDescription ??
							i18n.baseText('settings.mcp.yourClient.description')
						"
					>
						<template #action>
							<component
								:is="discoverySettings?.connectHint ?? 'span'"
								v-model:dismissed="connectHintDismissed"
							>
								<N8nButton
									:variant="discoveryOverrides?.connectVariant ?? 'outline'"
									size="medium"
									icon="mcp"
									:label="i18n.baseText('settings.mcp.yourClient.connect')"
									data-test-id="mcp-connect-client-button"
									@click="onConnectClient"
								/>
							</component>
						</template>
					</N8nSettingsRow>
					<N8nSettingsRow
						v-if="showPreferencesConnectionRow"
						:title="i18n.baseText('settings.mcp.preferencesEntry.connectionRow.title')"
						:description="connectionRowDescription"
						data-test-id="mcp-preferences-connection-row"
					>
						<template #action>
							<N8nButton
								variant="outline"
								size="medium"
								icon="sliders-horizontal"
								:label="connectionRowButtonLabel"
								data-test-id="mcp-preferences-connection-row-button"
								data-attr="mcp-preferences-connection-row-button"
								@click="openPreferences('connection_row')"
							/>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection :title="i18n.baseText('settings.mcp.access.title')">
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.workflowsExposed.title')"
						:description="i18n.baseText('settings.mcp.workflowsExposed.description')"
						clickable
						data-test-id="mcp-workflows-exposed-row"
						@click="openWorkflowsView"
					>
						<template #action>
							<N8nSettingsRowConfigure :value="workflowsExposedValue" />
						</template>
					</N8nSettingsRow>
					<N8nSettingsRow
						v-if="canManageMcpInstance && isExposeAllOfferEnabled"
						:title="i18n.baseText('settings.mcp.autoExpose.title')"
						:description="i18n.baseText('settings.mcp.autoExpose.description')"
					>
						<template #action>
							<N8nSwitch
								data-test-id="mcp-auto-expose-toggle"
								size="large"
								:model-value="mcpStore.autoExposeNewWorkflows"
								:disabled="mcpStore.mcpManagedByEnv || autoExposeSaving"
								@update:model-value="onAutoExposeSwitchUpdate"
							/>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
				<N8nSettingsRowGroup v-if="agentsEnabled">
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.agentsExposed.title')"
						:description="i18n.baseText('settings.mcp.agentsExposed.description')"
						clickable
						data-test-id="mcp-agents-exposed-row"
						@click="openAgentsView"
					>
						<template #action>
							<N8nSettingsRowConfigure :value="agentsExposedValue" />
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
				<N8nSettingsRowGroup v-if="canManageMcpInstance">
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.callbackUrls.title')"
						:description="i18n.baseText('settings.mcp.callbackUrls.description')"
						clickable
						data-test-id="mcp-callback-urls-row"
						@click="showCallbackUrlsDialog = true"
					>
						<template #action>
							<N8nSettingsRowConfigure :value="callbackUrlsValue" />
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection
				v-if="canManageMcpInstance"
				:title="i18n.baseText('settings.mcp.context.title')"
				data-test-id="mcp-context-section"
			>
				<N8nSettingsRowGroup>
					<N8nSettingsEnableRow
						:title="i18n.baseText('settings.mcp.preferences.title')"
						:description="i18n.baseText('settings.mcp.preferences.description')"
						:enabled="mcpStore.preferencesEnabled && globalPreferencesEnabled"
						:disabled="!canToggleMCP || preferencesSaving || !globalPreferencesEnabled"
						:show-enterprise-readiness-badge="settingsStore.isEnterprisePlan"
						switch-test-id="mcp-preferences-toggle"
						@update:enabled="onTogglePreferences"
					/>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection
				v-if="showGatewayCreditsSection"
				:title="i18n.baseText('settings.mcp.gatewayCredits.title')"
				:description="i18n.baseText('settings.mcp.gatewayCredits.description')"
				data-test-id="mcp-gateway-credits-section"
			>
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.gatewayCredits.access.title')"
						:description="i18n.baseText('settings.mcp.gatewayCredits.access.description')"
					>
						<template #action>
							<N8nSelect2
								:model-value="mcpStore.gatewayCreditsAccess"
								:items="gatewayCreditsAccessItems"
								size="medium"
								:disabled="gatewayCreditsDisabled || gatewayCreditsSaving"
								:aria-label="i18n.baseText('settings.mcp.gatewayCredits.access.title')"
								data-test-id="mcp-gateway-credits-access-select"
								data-attr="mcp-gateway-credits-access-select"
								@update:model-value="onGatewayCreditsAccessUpdate"
							/>
						</template>
					</N8nSettingsRow>
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.gatewayCredits.dailyLimit.title')"
						:description="i18n.baseText('settings.mcp.gatewayCredits.dailyLimit.description')"
					>
						<template #action>
							<N8nInputNumber
								:model-value="gatewayCreditsDailyLimitDraft"
								:min="1"
								:step="1"
								size="medium"
								:disabled="gatewayCreditsDisabled"
								data-test-id="mcp-gateway-credits-daily-limit-input"
								data-attr="mcp-gateway-credits-daily-limit-input"
								@update:model-value="onGatewayCreditsDailyLimitUpdate"
							/>
						</template>
					</N8nSettingsRow>
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.gatewayCredits.redirectUris.title')"
						:description="i18n.baseText('settings.mcp.gatewayCredits.redirectUris.description')"
						:max-description-lines="3"
						:clickable="!gatewayCreditsDisabled"
						data-test-id="mcp-gateway-credits-redirect-uris-row"
						data-attr="mcp-gateway-credits-redirect-uris-row"
						@click="openGatewayCreditsRedirectUrisDialog"
					>
						<template #action>
							<N8nSettingsRowConfigure
								v-if="!gatewayCreditsDisabled"
								:value="gatewayCreditsRedirectUrisValue"
							/>
							<N8nText
								v-else
								size="small"
								color="text-base"
								data-test-id="mcp-gateway-credits-redirect-uris-value"
							>
								{{ gatewayCreditsRedirectUrisValue }}
							</N8nText>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection :title="i18n.baseText('settings.mcp.connectedClients.title')">
				<N8nSettingsRowGroup v-if="previewClients.length > 0" data-test-id="mcp-clients-preview">
					<McpConnectedClientRow
						v-for="client in previewClients"
						:key="client.id"
						:client="client"
						:scope-tools="mcpStore.oauthClientScopeTools"
						@click="openClientDetails(client)"
						@revoke="requestRevoke(client)"
					/>
				</N8nSettingsRowGroup>
				<N8nSettingsRowGroup v-if="showViewAllRow">
					<N8nSettingsRow
						:title="i18n.baseText('settings.mcp.connectedClients.viewAll.title')"
						:description="
							isLoadingClients
								? UNKNOWN_COUNT_VALUE
								: i18n.baseText('settings.mcp.connectedClients.viewAll.description', {
										adjustToNumber: connectedClientsTotal,
										interpolate: { count: String(connectedClientsTotal) },
									})
						"
						clickable
						data-test-id="mcp-clients-view-all-row"
						@click="openClientsView"
					>
						<template #action>
							<N8nSettingsRowConfigure
								:value="i18n.baseText('settings.mcp.connectedClients.viewAll.action')"
							/>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>
		</template>

		<N8nDialog
			v-model:open="showDisableDialog"
			size="small"
			:header="i18n.baseText('settings.mcp.status.disableDialog.title')"
			data-test-id="mcp-disable-dialog"
		>
			<N8nDialogBody>
				<N8nDialogDescription>
					{{ i18n.baseText('settings.mcp.status.disableDialog.description') }}
				</N8nDialogDescription>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nDialogClose as-child>
					<N8nButton variant="outline" :label="i18n.baseText('generic.cancel')" />
				</N8nDialogClose>
				<N8nButton
					variant="destructive"
					:label="i18n.baseText('settings.mcp.status.disableDialog.confirm')"
					data-test-id="mcp-disable-dialog-confirm"
					@click="onConfirmDisable"
				/>
			</N8nDialogFooter>
		</N8nDialog>

		<McpConnectClientDialog />

		<OAuthClientDetailsModal
			v-model:open="detailsOpen"
			:client="detailsClient"
			@revoke="requestRevoke"
		/>

		<RevokeOAuthClientConfirmModal
			:client="revokeClient"
			:open="!!revokeClient"
			:loading="revoking"
			:revoking-for-other="!!revokeClient && isRevokingForOther(revokeClient)"
			@confirm="confirmRevoke"
			@cancel="cancelRevoke"
			@update:open="cancelRevoke"
		/>

		<McpAllowedCallbackUrlsDialog
			v-model:open="showCallbackUrlsDialog"
			:uris="mcpStore.allowedRedirectUris"
			:saving="savingCallbackUrls"
			@save="onSaveCallbackUrls"
		/>

		<McpGatewayCreditsRedirectUrisDialog
			v-model:open="showGatewayCreditsRedirectUrisDialog"
			:uris="mcpStore.gatewayCreditsAllowedRedirectUris"
			:saving="savingGatewayCreditsRedirectUris"
			@save="onSaveGatewayCreditsRedirectUris"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
/* Collapse the layout's own top inset; the settings shell already pads the page top. */
.layout {
	padding-top: 0;
}
</style>
