import { defineStore } from 'pinia';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { MCP_CLIENTS_PREVIEW_LIMIT, MCP_ENDPOINT, MCP_STORE } from './mcp.constants';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	updateMcpSettings,
	toggleWorkflowsMcpAccessApi,
	toggleAgentsMcpAccessApi,
	fetchApiKey,
	rotateApiKey,
	fetchOAuthClients,
	fetchInstanceMcpClientStats,
	deleteOAuthClient,
	fetchMcpEligibleWorkflows,
	fetchMcpExposedWorkflows,
	fetchMcpAgents,
	getAllowedRedirectUris,
	getGatewayCreditsAllowedRedirectUris,
	updateAllowedRedirectUris,
	type McpSettingsResponse,
	type ToggleWorkflowsMcpAccessResponse,
	type ToggleWorkflowsMcpAccessTarget,
	type ToggleAgentsMcpAccessResponse,
	type ToggleAgentsMcpAccessTarget,
} from './mcp.api';
import type { McpAgent, McpWorkflow } from './mcp.types';
import { computed, ref } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { EMPTY_OAUTH_CLIENT_FILTERS, type OAuthClientFilters } from './clients.utils';
import {
	MCP_GATEWAY_CREDITS_DEFAULT_ACCESS,
	MCP_GATEWAY_CREDITS_DEFAULT_DAILY_LIMIT_USD,
	type ApiKey,
	type InstanceMcpClientStatsResponseDto,
	type ListOAuthClientsResponseDto,
	type McpGatewayCreditsAccess,
	type OAuthClientResponseDto,
	type DeleteOAuthClientResponseDto,
} from '@n8n/api-types';
import { i18n } from '@n8n/i18n';

export const useMCPStore = defineStore(MCP_STORE, () => {
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();

	const currentUserMCPKey = ref<ApiKey | null>(null);
	const oauthClients = ref<OAuthClientResponseDto[]>([]);
	/** The current user's first few connected clients, previewed on the settings overview. */
	const oauthClientsPreview = ref<OAuthClientResponseDto[]>([]);
	const oauthClientScopeTools = ref<Record<string, string[]> | undefined>(undefined);
	const oauthClientsOwnership = ref<'mine' | 'all'>('mine');
	const oauthClientTotals = ref<{ mine: number; all?: number }>({ mine: 0 });
	const oauthClientsPage = ref(0);
	const oauthClientsPageSize = ref(10);
	const oauthClientsFilters = ref<OAuthClientFilters>({ ...EMPTY_OAUTH_CLIENT_FILTERS });
	/** Total rows matching the filters (across all pages) for the current ownership. */
	const oauthClientsCount = ref(0);
	/** Distinct consent owners for the "Connected by" filter (managers only). */
	const oauthClientOwners = ref<Array<NonNullable<OAuthClientResponseDto['owner']>>>([]);
	/** Monotonic token so a slow in-flight list fetch can't overwrite a newer one. */
	let oauthClientsRequestSeq = 0;
	/** Same guard for the overview preview fetch. */
	let oauthClientsPreviewRequestSeq = 0;
	/**
	 * Totals and scope tools are instance-wide and come back with both the list
	 * and the preview fetch; this token keeps an older response of either kind
	 * from overwriting a newer one.
	 */
	let oauthClientMetadataRequestSeq = 0;
	const allowedRedirectUris = ref<string[]>([]);
	const instanceClientStats = ref<InstanceMcpClientStatsResponseDto | null>(null);
	const connectPopoverOpen = ref(false);

	const mcpAccessEnabled = computed(() => !!settingsStore.moduleSettings.mcp?.mcpAccessEnabled);
	const mcpManagedByEnv = computed(() => !!settingsStore.moduleSettings.mcp?.mcpManagedByEnv);
	const autoExposeNewWorkflows = computed(
		() => !!settingsStore.moduleSettings.mcp?.autoExposeNewWorkflows,
	);
	const preferencesEnabled = computed(() => !!settingsStore.moduleSettings.mcp?.preferencesEnabled);
	/** True when Gateway credits are enabled on this instance. */
	const gatewayCreditsAvailable = computed(
		() => !!settingsStore.moduleSettings.mcp?.gatewayCreditsAvailable,
	);
	const gatewayCreditsAccess = computed(
		() =>
			settingsStore.moduleSettings.mcp?.gatewayCreditsAccess ?? MCP_GATEWAY_CREDITS_DEFAULT_ACCESS,
	);
	const gatewayCreditsDailyLimitUsd = computed(
		() =>
			settingsStore.moduleSettings.mcp?.gatewayCreditsDailyLimitUsd ??
			MCP_GATEWAY_CREDITS_DEFAULT_DAILY_LIMIT_USD,
	);

	// Not in the module settings, which every user can read. Loaded for users with mcp:gatewayCredits.
	const gatewayCreditsAllowedRedirectUris = ref<string[]>([]);
	/** False until the allowlist loads. Saving before then would replace the stored list. */
	const gatewayCreditsAllowedRedirectUrisLoaded = ref(false);
	// Each counter grows when a request for its value starts. A response that is no longer the
	// latest is not applied, so a slow earlier request cannot overwrite a newer value.
	let allowlistRequestSeq = 0;
	let dailyLimitRequestSeq = 0;

	// Backend-provided canonical URL, so a configured dedicated MCP base URL is
	// reflected; the editor-base fallback covers settings not yet loaded.
	const serverUrl = computed(
		() =>
			settingsStore.moduleSettings.mcp?.serverUrl ?? `${rootStore.urlBaseEditor}${MCP_ENDPOINT}`,
	);

	async function fetchWorkflowsAvailableForMCP(
		page = 1,
		pageSize = 50,
	): Promise<{ data: McpWorkflow[]; count: number }> {
		const { data, count } = await fetchMcpExposedWorkflows(rootStore.restApiContext, {
			skip: (page - 1) * pageSize,
			take: pageSize,
		});
		return { data, count };
	}

	/**
	 * Runs a page fetch, clamping to the last non-empty page when the requested
	 * one shrank away (e.g. after removing access). Returns the effective 1-based
	 * page so callers can sync their table state.
	 */
	async function clampToLastPage<T>(
		fetchPage: (page: number, pageSize: number) => Promise<{ data: T[]; count: number }>,
		page: number,
		pageSize: number,
	): Promise<{ data: T[]; count: number; page: number }> {
		const response = await fetchPage(page, pageSize);
		if (response.data.length === 0 && response.count > 0 && page > 1) {
			const maxPage = Math.max(1, Math.ceil(response.count / pageSize));
			const clamped = await fetchPage(maxPage, pageSize);
			return { ...clamped, page: maxPage };
		}
		return { ...response, page };
	}

	async function fetchWorkflowsAvailableForMCPPage(
		page: number,
		pageSize: number,
	): Promise<{ data: McpWorkflow[]; count: number; page: number }> {
		return await clampToLastPage(fetchWorkflowsAvailableForMCP, page, pageSize);
	}

	async function fetchAgentsAvailableForMCP(
		page = 1,
		pageSize = 50,
	): Promise<{ data: McpAgent[]; count: number }> {
		const { data, count } = await fetchMcpAgents(rootStore.restApiContext, {
			offset: (page - 1) * pageSize,
			limit: pageSize,
			availableInMCP: true,
		});
		return { data, count };
	}

	async function fetchAgentsAvailableForMCPPage(
		page: number,
		pageSize: number,
	): Promise<{ data: McpAgent[]; count: number; page: number }> {
		return await clampToLastPage(fetchAgentsAvailableForMCP, page, pageSize);
	}

	// The PATCH endpoint always returns every current value, so local state can
	// be synced from the response without a follow-up module-settings fetch.
	function applyMcpSettingsResponse(response: McpSettingsResponse) {
		settingsStore.moduleSettings.mcp = {
			mcpManagedByEnv: false,
			...(settingsStore.moduleSettings.mcp ?? {}),
			mcpAccessEnabled: response.mcpAccessEnabled,
			autoExposeNewWorkflows: response.autoExposeNewWorkflows,
			preferencesEnabled: response.preferencesEnabled,
			gatewayCreditsAccess: response.gatewayCreditsAccess,
			gatewayCreditsDailyLimitUsd: response.gatewayCreditsDailyLimitUsd,
		};
	}

	async function setMcpAccessEnabled(enabled: boolean): Promise<boolean> {
		const response = await updateMcpSettings(rootStore.restApiContext, {
			mcpAccessEnabled: enabled,
		});
		applyMcpSettingsResponse(response);
		return response.mcpAccessEnabled;
	}

	async function setAutoExposeNewWorkflows(enabled: boolean): Promise<boolean> {
		const response = await updateMcpSettings(rootStore.restApiContext, {
			autoExposeNewWorkflows: enabled,
		});
		applyMcpSettingsResponse(response);
		return response.autoExposeNewWorkflows;
	}

	async function setPreferencesEnabled(enabled: boolean): Promise<void> {
		const response = await updateMcpSettings(rootStore.restApiContext, {
			preferencesEnabled: enabled,
		});
		applyMcpSettingsResponse(response);
	}

	async function setGatewayCreditsAccess(
		access: McpGatewayCreditsAccess,
	): Promise<McpGatewayCreditsAccess> {
		const response = await updateMcpSettings(rootStore.restApiContext, {
			gatewayCreditsAccess: access,
		});
		applyMcpSettingsResponse(response);
		return response.gatewayCreditsAccess;
	}

	async function setGatewayCreditsDailyLimitUsd(limitUsd: number): Promise<number> {
		const seq = ++dailyLimitRequestSeq;
		const response = await updateMcpSettings(rootStore.restApiContext, {
			gatewayCreditsDailyLimitUsd: limitUsd,
		});
		if (seq !== dailyLimitRequestSeq) return gatewayCreditsDailyLimitUsd.value;
		applyMcpSettingsResponse(response);
		return response.gatewayCreditsDailyLimitUsd;
	}

	/** Saves the list. The server normalizes the URIs, so the store keeps the saved form. */
	async function setGatewayCreditsAllowedRedirectUris(uris: string[]): Promise<string[]> {
		const seq = ++allowlistRequestSeq;
		const response = await updateMcpSettings(rootStore.restApiContext, {
			gatewayCreditsAllowedRedirectUris: uris,
		});
		applyMcpSettingsResponse(response);
		if (seq === allowlistRequestSeq && response.gatewayCreditsAllowedRedirectUris) {
			gatewayCreditsAllowedRedirectUris.value = response.gatewayCreditsAllowedRedirectUris;
			gatewayCreditsAllowedRedirectUrisLoaded.value = true;
		}
		return gatewayCreditsAllowedRedirectUris.value;
	}

	async function fetchGatewayCreditsAllowedRedirectUris(): Promise<string[]> {
		const seq = ++allowlistRequestSeq;
		// The list in memory can be older than the server's, so it is not editable until this fetch returns.
		gatewayCreditsAllowedRedirectUrisLoaded.value = false;
		const { uris } = await getGatewayCreditsAllowedRedirectUris(rootStore.restApiContext);
		if (seq === allowlistRequestSeq) {
			gatewayCreditsAllowedRedirectUris.value = uris;
			gatewayCreditsAllowedRedirectUrisLoaded.value = true;
		}
		return gatewayCreditsAllowedRedirectUris.value;
	}

	// Toggle MCP access for a single workflow
	async function toggleWorkflowMcpAccess(
		workflowId: string,
		availableInMCP: boolean,
	): Promise<ToggleWorkflowsMcpAccessResponse> {
		const response = await toggleWorkflowsMcpAccessApi(
			rootStore.restApiContext,
			{ workflowIds: [workflowId] },
			availableInMCP,
		);

		const confirmedIds = new Set([
			...(response.updatedIds ?? []),
			...(response.unchangedIds ?? []),
		]);

		if (!confirmedIds.has(workflowId)) {
			throw new Error(
				i18n.baseText('workflowSettings.toggleMCP.updateSkippedError', {
					interpolate: { workflowId },
				}),
			);
		}

		capabilityRegistry.use(capabilities.workflowMcpAccessSync)([workflowId], availableInMCP);

		return response;
	}

	/**
	 * Bulk-toggle MCP availability, scoped by an id list, a project,
	 * or a folder (+ descendants)
	 */
	async function toggleWorkflowsMcpAccess(
		target: ToggleWorkflowsMcpAccessTarget,
		availableInMCP: boolean,
	): Promise<ToggleWorkflowsMcpAccessResponse> {
		const response = await toggleWorkflowsMcpAccessApi(
			rootStore.restApiContext,
			target,
			availableInMCP,
		);

		const confirmedIds = new Set([
			...(response.updatedIds ?? []),
			...(response.unchangedIds ?? []),
		]);

		// Scope-mode responses carry no ids, so there is nothing to sync back.
		if (confirmedIds.size > 0) {
			capabilityRegistry.use(capabilities.workflowMcpAccessSync)([...confirmedIds], availableInMCP);
		}

		return response;
	}

	// Toggle MCP access for a single agent
	async function toggleAgentMcpAccess(
		agentId: string,
		availableInMCP: boolean,
	): Promise<ToggleAgentsMcpAccessResponse> {
		const response = await toggleAgentsMcpAccessApi(
			rootStore.restApiContext,
			{ agentIds: [agentId] },
			availableInMCP,
		);

		const confirmedIds = new Set([
			...(response.updatedIds ?? []),
			...(response.unchangedIds ?? []),
		]);

		if (!confirmedIds.has(agentId)) {
			throw new Error(
				i18n.baseText('agents.toggleMCP.updateSkippedError', {
					interpolate: { agentId },
				}),
			);
		}

		return response;
	}

	/** Bulk-toggle MCP availability for agents, scoped by an id list, a project, or all agents. */
	async function toggleAgentsMcpAccess(
		target: ToggleAgentsMcpAccessTarget,
		availableInMCP: boolean,
	): Promise<ToggleAgentsMcpAccessResponse> {
		return await toggleAgentsMcpAccessApi(rootStore.restApiContext, target, availableInMCP);
	}

	async function getOrCreateApiKey(): Promise<ApiKey> {
		const apiKey = await fetchApiKey(rootStore.restApiContext);
		currentUserMCPKey.value = apiKey;
		return apiKey;
	}

	async function generateNewApiKey(): Promise<ApiKey> {
		const apiKey = await rotateApiKey(rootStore.restApiContext);
		currentUserMCPKey.value = apiKey;
		return apiKey;
	}

	function resetCurrentUserMCPKey(): void {
		currentUserMCPKey.value = null;
	}

	function applyOAuthClientMetadata(seq: number, response: ListOAuthClientsResponseDto) {
		if (seq !== oauthClientMetadataRequestSeq) return;
		oauthClientScopeTools.value = response.scopeTools;
		oauthClientTotals.value = response.totals;
	}

	async function getAllOAuthClients(): Promise<OAuthClientResponseDto[]> {
		const seq = ++oauthClientsRequestSeq;
		const metadataSeq = ++oauthClientMetadataRequestSeq;
		const filters = oauthClientsFilters.value;
		const response = await fetchOAuthClients(rootStore.restApiContext, {
			ownership: oauthClientsOwnership.value,
			skip: oauthClientsPage.value * oauthClientsPageSize.value,
			take: oauthClientsPageSize.value,
			name: filters.search.trim() || undefined,
			ownerId: filters.ownerId ?? undefined,
			type: filters.type ?? undefined,
			connected: filters.connected ?? undefined,
		});

		// A newer request (tab switch, search, pagination) superseded this one
		// while it was in flight; drop the stale response so it can't overwrite
		// the current selection.
		if (seq !== oauthClientsRequestSeq) return response.data;

		// Clamp to the last page when the requested one shrank away (e.g. after a revoke)
		if (response.data.length === 0 && response.count > 0 && oauthClientsPage.value > 0) {
			oauthClientsPage.value = Math.max(
				0,
				Math.ceil(response.count / oauthClientsPageSize.value) - 1,
			);
			return await getAllOAuthClients();
		}

		oauthClients.value = response.data;
		applyOAuthClientMetadata(metadataSeq, response);
		oauthClientsCount.value = response.count;
		oauthClientOwners.value = response.owners ?? [];
		return response.data;
	}

	/**
	 * Fetches the current user's first connected clients for the overview preview.
	 * Always scoped to `mine`, and independent of the clients page's list state
	 * (ownership, page, filters), so a visit to the "All" tab can't leak other
	 * users' clients onto the overview. Totals and scope tools are instance-wide,
	 * so the response refreshes them too.
	 */
	async function fetchOAuthClientsPreview(
		limit = MCP_CLIENTS_PREVIEW_LIMIT,
	): Promise<OAuthClientResponseDto[]> {
		const seq = ++oauthClientsPreviewRequestSeq;
		const metadataSeq = ++oauthClientMetadataRequestSeq;
		const response = await fetchOAuthClients(rootStore.restApiContext, {
			ownership: 'mine',
			skip: 0,
			take: limit,
		});
		// A newer preview fetch (e.g. after a revoke) superseded this one.
		if (seq !== oauthClientsPreviewRequestSeq) return response.data;

		oauthClientsPreview.value = response.data;
		applyOAuthClientMetadata(metadataSeq, response);
		return response.data;
	}

	/**
	 * Drops the cached preview. The overview calls this when it unmounts so the
	 * per-user rows never outlive the page, e.g. into another user's session
	 * after a soft-redirect logout and login. Bumping the sequence also
	 * invalidates a fetch still in flight, so its response can't repopulate the
	 * preview after the page is gone.
	 */
	function clearOAuthClientsPreview(): void {
		oauthClientsPreviewRequestSeq++;
		oauthClientsPreview.value = [];
	}

	async function setOAuthClientsOwnership(ownership: 'mine' | 'all'): Promise<void> {
		oauthClientsOwnership.value = ownership;
		oauthClientsPage.value = 0;
		oauthClientsFilters.value = { ...EMPTY_OAUTH_CLIENT_FILTERS };
		await getAllOAuthClients();
	}

	async function setOAuthClientsFilters(filters: OAuthClientFilters): Promise<void> {
		oauthClientsFilters.value = filters;
		oauthClientsPage.value = 0;
		await getAllOAuthClients();
	}

	async function setOAuthClientsPagination(page: number, pageSize: number): Promise<void> {
		// A page-size change restarts from the first page
		oauthClientsPage.value = pageSize === oauthClientsPageSize.value ? page : 0;
		oauthClientsPageSize.value = pageSize;
		await getAllOAuthClients();
	}

	async function getInstanceClientStats(): Promise<InstanceMcpClientStatsResponseDto | null> {
		try {
			const stats = await fetchInstanceMcpClientStats(rootStore.restApiContext);
			instanceClientStats.value = stats;
			return stats;
		} catch {
			// Endpoint is admin-only; non-admin members get 403. Swallow silently
			// so the settings page still renders for them.
			instanceClientStats.value = null;
			return null;
		}
	}

	/**
	 * Revokes a client's grant. By default the clients page's list is refetched
	 * afterwards; callers that don't show that list (the overview) pass
	 * `refreshList: false` and refresh their own data instead, so the list's
	 * persisted ownership and filters are never requested from elsewhere.
	 */
	async function removeOAuthClient(
		clientId: string,
		userId?: string,
		{ refreshList = true }: { refreshList?: boolean } = {},
	): Promise<DeleteOAuthClientResponseDto> {
		const response = await deleteOAuthClient(rootStore.restApiContext, clientId, userId);
		if (!refreshList) return response;
		// Refetch instead of splicing locally so the tab totals stay accurate. The
		// revoke already succeeded, so keep the refresh best-effort: a failed
		// refetch must not turn a successful revoke into a reported error.
		try {
			await getAllOAuthClients();
		} catch {
			// Stale list/totals are acceptable; the next interaction refetches.
		}
		return response;
	}

	async function getMcpEligibleWorkflows(options?: {
		take?: number;
		skip?: number;
		query?: string;
	}): Promise<{ count: number; data: McpWorkflow[] }> {
		return await fetchMcpEligibleWorkflows(rootStore.restApiContext, options);
	}

	async function getMcpEligibleAgents(options?: {
		limit?: number;
		offset?: number;
		query?: string;
	}): Promise<{ count: number; data: McpAgent[] }> {
		return await fetchMcpAgents(rootStore.restApiContext, options);
	}

	function openConnectPopover(): void {
		connectPopoverOpen.value = true;
	}

	function closeConnectPopover(): void {
		connectPopoverOpen.value = false;
	}

	async function fetchAllowedRedirectUris(): Promise<string[]> {
		const response = await getAllowedRedirectUris(rootStore.restApiContext);
		allowedRedirectUris.value = response.uris;
		return response.uris;
	}

	async function setAllowedRedirectUris(uris: string[]): Promise<void> {
		await updateAllowedRedirectUris(rootStore.restApiContext, uris);
		allowedRedirectUris.value = uris;
	}

	return {
		mcpAccessEnabled,
		mcpManagedByEnv,
		autoExposeNewWorkflows,
		preferencesEnabled,
		gatewayCreditsAvailable,
		gatewayCreditsAccess,
		gatewayCreditsDailyLimitUsd,
		gatewayCreditsAllowedRedirectUris,
		gatewayCreditsAllowedRedirectUrisLoaded,
		serverUrl,
		fetchWorkflowsAvailableForMCP,
		fetchWorkflowsAvailableForMCPPage,
		fetchAgentsAvailableForMCP,
		fetchAgentsAvailableForMCPPage,
		setMcpAccessEnabled,
		setAutoExposeNewWorkflows,
		setPreferencesEnabled,
		setGatewayCreditsAccess,
		setGatewayCreditsDailyLimitUsd,
		setGatewayCreditsAllowedRedirectUris,
		fetchGatewayCreditsAllowedRedirectUris,
		toggleWorkflowMcpAccess,
		toggleWorkflowsMcpAccess,
		toggleAgentMcpAccess,
		toggleAgentsMcpAccess,
		currentUserMCPKey,
		getOrCreateApiKey,
		generateNewApiKey,
		resetCurrentUserMCPKey,
		oauthClients,
		oauthClientsPreview,
		fetchOAuthClientsPreview,
		clearOAuthClientsPreview,
		oauthClientsOwnership,
		oauthClientTotals,
		oauthClientOwners,
		oauthClientsPage,
		oauthClientsPageSize,
		oauthClientsFilters,
		oauthClientsCount,
		setOAuthClientsOwnership,
		setOAuthClientsFilters,
		setOAuthClientsPagination,
		instanceClientStats,
		getAllOAuthClients,
		oauthClientScopeTools,
		getInstanceClientStats,
		removeOAuthClient,
		getMcpEligibleWorkflows,
		getMcpEligibleAgents,
		allowedRedirectUris,
		fetchAllowedRedirectUris,
		setAllowedRedirectUris,
		connectPopoverOpen,
		openConnectPopover,
		closeConnectPopover,
	};
});
