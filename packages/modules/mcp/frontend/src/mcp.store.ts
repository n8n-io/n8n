import { defineStore } from 'pinia';
import { MCP_CLIENTS_PREVIEW_LIMIT, MCP_ENDPOINT, MCP_STORE } from './mcp.constants';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	updateMcpSettings,
	fetchOAuthClients,
	fetchInstanceMcpClientStats,
	deleteOAuthClient,
	getAllowedRedirectUris,
	updateAllowedRedirectUris,
	type McpSettingsResponse,
} from './mcp.api';
import { computed, ref } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { EMPTY_OAUTH_CLIENT_FILTERS, type OAuthClientFilters } from './clients.utils';
import type {
	InstanceMcpClientStatsResponseDto,
	ListOAuthClientsResponseDto,
	OAuthClientResponseDto,
	DeleteOAuthClientResponseDto,
} from '@n8n/api-types';

export const useMCPStore = defineStore(MCP_STORE, () => {
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();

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
	const preferencesEnabled = computed(() => !!settingsStore.moduleSettings.mcp?.preferencesEnabled);
	const skillsEnabled = computed(() => !!settingsStore.moduleSettings.mcp?.skillsEnabled);

	// Backend-provided canonical URL, so a configured dedicated MCP base URL is
	// reflected; the editor-base fallback covers settings not yet loaded.
	const serverUrl = computed(
		() =>
			settingsStore.moduleSettings.mcp?.serverUrl ?? `${rootStore.urlBaseEditor}${MCP_ENDPOINT}`,
	);

	// The PATCH endpoint always returns every current value, so local state can
	// be synced from the response without a follow-up module-settings fetch.
	function applyMcpSettingsResponse(response: McpSettingsResponse) {
		settingsStore.moduleSettings.mcp = {
			mcpManagedByEnv: false,
			...(settingsStore.moduleSettings.mcp ?? {}),
			...response,
		};
	}

	async function setMcpAccessEnabled(enabled: boolean): Promise<boolean> {
		const response = await updateMcpSettings(rootStore.restApiContext, {
			mcpAccessEnabled: enabled,
		});
		applyMcpSettingsResponse(response);
		return response.mcpAccessEnabled;
	}

	async function setSkillsEnabled(enabled: boolean): Promise<void> {
		const response = await updateMcpSettings(rootStore.restApiContext, { skillsEnabled: enabled });
		applyMcpSettingsResponse(response);
	}

	async function setPreferencesEnabled(enabled: boolean): Promise<void> {
		const response = await updateMcpSettings(rootStore.restApiContext, {
			preferencesEnabled: enabled,
		});
		applyMcpSettingsResponse(response);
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
		preferencesEnabled,
		skillsEnabled,
		serverUrl,
		setMcpAccessEnabled,
		setPreferencesEnabled,
		setSkillsEnabled,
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
		allowedRedirectUris,
		fetchAllowedRedirectUris,
		setAllowedRedirectUris,
		connectPopoverOpen,
		openConnectPopover,
		closeConnectPopover,
	};
});
