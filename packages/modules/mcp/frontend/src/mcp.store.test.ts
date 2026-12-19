import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

import * as mcpApi from './mcp.api';
import { useMCPStore } from './mcp.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createOAuthClient } from './mcp.test.utils';

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

describe('mcp.store', () => {
	let store: ReturnType<typeof useMCPStore>;

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
		store = useMCPStore();
	});

	describe('fetchOAuthClientsPreview', () => {
		it("fetches the user's own first clients regardless of the list's ownership and filters", async () => {
			const client = createOAuthClient();
			const fetchSpy = vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [client],
				count: 1,
				totals: { mine: 1, all: 3 },
				scopeTools: { 'workflow:read': ['list_workflows'] },
			});
			store.oauthClientsOwnership = 'all';
			store.oauthClientsPage = 2;
			store.oauthClientsFilters = {
				search: 'claude',
				type: 'cli',
				ownerId: 'user-1',
				connected: 'last7',
			};

			await store.fetchOAuthClientsPreview();

			expect(fetchSpy).toHaveBeenCalledWith({}, { ownership: 'mine', skip: 0, take: 3 });
			expect(store.oauthClientsPreview).toEqual([client]);
			expect(store.oauthClientTotals).toEqual({ mine: 1, all: 3 });
			expect(store.oauthClientScopeTools).toEqual({ 'workflow:read': ['list_workflows'] });
		});

		it('discards a stale preview response superseded by a newer one', async () => {
			let resolveStale!: (value: Awaited<ReturnType<typeof mcpApi.fetchOAuthClients>>) => void;
			const stale = new Promise<Awaited<ReturnType<typeof mcpApi.fetchOAuthClients>>>((resolve) => {
				resolveStale = resolve;
			});
			vi.spyOn(mcpApi, 'fetchOAuthClients')
				.mockReturnValueOnce(stale)
				.mockResolvedValueOnce({
					data: [createOAuthClient({ id: 'new' })],
					count: 1,
					totals: { mine: 1 },
				});

			const staleCall = store.fetchOAuthClientsPreview(); // in flight
			await store.fetchOAuthClientsPreview(); // newer request commits 'new'
			resolveStale({
				data: [createOAuthClient({ id: 'stale' })],
				count: 1,
				totals: { mine: 99 },
			});
			await staleCall;

			expect(store.oauthClientsPreview.map((client) => client.id)).toEqual(['new']);
			expect(store.oauthClientTotals).toEqual({ mine: 1 });
		});

		it("does not let a slow preview overwrite the list's newer totals and scope tools", async () => {
			let resolvePreview!: (value: Awaited<ReturnType<typeof mcpApi.fetchOAuthClients>>) => void;
			const preview = new Promise<Awaited<ReturnType<typeof mcpApi.fetchOAuthClients>>>(
				(resolve) => {
					resolvePreview = resolve;
				},
			);
			vi.spyOn(mcpApi, 'fetchOAuthClients')
				.mockReturnValueOnce(preview)
				.mockResolvedValueOnce({
					data: [],
					count: 0,
					totals: { mine: 2, all: 5 },
					scopeTools: { 'workflow:read': ['search_workflows'] },
				});

			const previewCall = store.fetchOAuthClientsPreview(); // in flight
			await store.getAllOAuthClients(); // newer list fetch commits its metadata
			resolvePreview({
				data: [createOAuthClient()],
				count: 1,
				totals: { mine: 1, all: 4 },
				scopeTools: { 'workflow:read': ['stale'] },
			});
			await previewCall;

			// The preview rows are still applied (no newer preview exists)...
			expect(store.oauthClientsPreview).toHaveLength(1);
			// ...but the instance-wide metadata keeps the newer list response.
			expect(store.oauthClientTotals).toEqual({ mine: 2, all: 5 });
			expect(store.oauthClientScopeTools).toEqual({ 'workflow:read': ['search_workflows'] });
		});

		it('clears the cached preview', async () => {
			vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [createOAuthClient()],
				count: 1,
				totals: { mine: 1 },
			});
			await store.fetchOAuthClientsPreview();
			expect(store.oauthClientsPreview).toHaveLength(1);

			store.clearOAuthClientsPreview();

			expect(store.oauthClientsPreview).toEqual([]);
		});

		it('keeps a fetch that was in flight when the preview was cleared from repopulating it', async () => {
			let resolveInFlight!: (value: Awaited<ReturnType<typeof mcpApi.fetchOAuthClients>>) => void;
			vi.spyOn(mcpApi, 'fetchOAuthClients').mockReturnValue(
				new Promise((resolve) => {
					resolveInFlight = resolve;
				}),
			);

			const inFlight = store.fetchOAuthClientsPreview();
			store.clearOAuthClientsPreview(); // e.g. the overview unmounted
			resolveInFlight({ data: [createOAuthClient()], count: 1, totals: { mine: 1 } });
			await inFlight;

			expect(store.oauthClientsPreview).toEqual([]);
		});

		it("leaves the clients page's list state untouched", async () => {
			const listed = createOAuthClient({ id: 'listed' });
			vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [createOAuthClient({ id: 'previewed' })],
				count: 1,
				totals: { mine: 1 },
			});
			store.oauthClients = [listed];
			store.oauthClientsOwnership = 'all';
			store.oauthClientsPage = 2;
			store.oauthClientsCount = 40;

			await store.fetchOAuthClientsPreview();

			expect(store.oauthClients).toEqual([listed]);
			expect(store.oauthClientsOwnership).toBe('all');
			expect(store.oauthClientsPage).toBe(2);
			expect(store.oauthClientsCount).toBe(40);
		});
	});

	describe('OAuth clients ownership', () => {
		it('fetches the current page with ownership, pagination and filters', async () => {
			const client = createOAuthClient();
			const fetchSpy = vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [client],
				count: 1,
				totals: { mine: 1, all: 3 },
			});

			await store.getAllOAuthClients();

			expect(fetchSpy).toHaveBeenCalledWith({}, { ownership: 'mine', skip: 0, take: 10 });
			expect(store.oauthClients).toEqual([client]);
			expect(store.oauthClientTotals).toEqual({ mine: 1, all: 3 });
			expect(store.oauthClientsCount).toBe(1);
		});

		it('switches ownership, resetting page and filters, and refetches', async () => {
			const fetchSpy = vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [],
				count: 0,
				totals: { mine: 0, all: 0 },
			});

			store.oauthClientsFilters = {
				search: 'claude',
				type: 'cli',
				ownerId: 'user-1',
				connected: 'last7',
			};

			await store.setOAuthClientsOwnership('all');

			expect(store.oauthClientsOwnership).toBe('all');
			expect(store.oauthClientsFilters).toEqual({
				search: '',
				type: null,
				ownerId: null,
				connected: null,
			});
			expect(fetchSpy).toHaveBeenCalledWith({}, { ownership: 'all', skip: 0, take: 10 });
		});

		it('sends the active filters as query params and resets the page', async () => {
			const fetchSpy = vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [],
				count: 0,
				totals: { mine: 0 },
			});

			store.oauthClientsPage = 2;
			await store.setOAuthClientsFilters({
				search: '  claude ',
				type: 'cli',
				ownerId: 'user-1',
				connected: 'last30',
			});

			expect(store.oauthClientsPage).toBe(0);
			expect(fetchSpy).toHaveBeenCalledWith(
				{},
				{
					ownership: 'mine',
					skip: 0,
					take: 10,
					name: 'claude',
					ownerId: 'user-1',
					type: 'cli',
					connected: 'last30',
				},
			);
		});

		it('paginates server-side and restarts from the first page on a page-size change', async () => {
			const fetchSpy = vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [createOAuthClient()],
				count: 40,
				totals: { mine: 40 },
			});

			await store.setOAuthClientsPagination(2, 10);
			expect(fetchSpy).toHaveBeenLastCalledWith({}, { ownership: 'mine', skip: 20, take: 10 });

			await store.setOAuthClientsPagination(2, 25);
			expect(store.oauthClientsPage).toBe(0);
			expect(fetchSpy).toHaveBeenLastCalledWith({}, { ownership: 'mine', skip: 0, take: 25 });
		});

		it('clamps to the last page when the requested one shrank away', async () => {
			const fetchSpy = vi
				.spyOn(mcpApi, 'fetchOAuthClients')
				.mockResolvedValueOnce({ data: [], count: 11, totals: { mine: 11 } })
				.mockResolvedValueOnce({
					data: [createOAuthClient()],
					count: 11,
					totals: { mine: 11 },
				});

			await store.setOAuthClientsPagination(5, 10);

			expect(store.oauthClientsPage).toBe(1);
			expect(fetchSpy).toHaveBeenLastCalledWith({}, { ownership: 'mine', skip: 10, take: 10 });
		});

		it('stores the distinct owners returned by the server', async () => {
			const jane = { id: 'user-1', firstName: 'Jane', lastName: 'Doe', email: 'jane@n8n.io' };
			const adam = { id: 'user-2', firstName: 'Adam', lastName: 'Ant', email: 'adam@n8n.io' };
			vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [createOAuthClient({ id: 'a', owner: jane })],
				count: 1,
				totals: { mine: 1, all: 3 },
				owners: [adam, jane],
			});

			await store.getAllOAuthClients();

			expect(store.oauthClientOwners).toEqual([adam, jane]);
		});

		it('passes the target userId on revoke and refetches the list', async () => {
			const deleteSpy = vi.spyOn(mcpApi, 'deleteOAuthClient').mockResolvedValue({
				success: true,
				message: 'ok',
			});
			const fetchSpy = vi.spyOn(mcpApi, 'fetchOAuthClients').mockResolvedValue({
				data: [],
				count: 0,
				totals: { mine: 0, all: 0 },
			});

			await store.removeOAuthClient('client-1', 'user-2');

			expect(deleteSpy).toHaveBeenCalledWith({}, 'client-1', 'user-2');
			expect(fetchSpy).toHaveBeenCalled();
			expect(store.oauthClientTotals).toEqual({ mine: 0, all: 0 });
		});

		it('keeps a successful revoke successful when the totals refetch fails', async () => {
			vi.spyOn(mcpApi, 'deleteOAuthClient').mockResolvedValue({ success: true, message: 'ok' });
			vi.spyOn(mcpApi, 'fetchOAuthClients').mockRejectedValue(new Error('refetch failed'));

			await expect(store.removeOAuthClient('client-1')).resolves.toEqual({
				success: true,
				message: 'ok',
			});
		});

		it("skips the list refetch when the caller doesn't show the list", async () => {
			vi.spyOn(mcpApi, 'deleteOAuthClient').mockResolvedValue({ success: true, message: 'ok' });
			const fetchSpy = vi.spyOn(mcpApi, 'fetchOAuthClients');

			await store.removeOAuthClient('client-1', undefined, { refreshList: false });

			expect(fetchSpy).not.toHaveBeenCalled();
		});

		it('ignores a stale in-flight list response superseded by a newer request', async () => {
			let resolveStale!: (value: Awaited<ReturnType<typeof mcpApi.fetchOAuthClients>>) => void;
			const stale = new Promise<Awaited<ReturnType<typeof mcpApi.fetchOAuthClients>>>((resolve) => {
				resolveStale = resolve;
			});
			vi.spyOn(mcpApi, 'fetchOAuthClients')
				.mockReturnValueOnce(stale)
				.mockResolvedValueOnce({
					data: [createOAuthClient({ id: 'new' })],
					count: 1,
					totals: { mine: 1 },
				});

			const staleCall = store.getAllOAuthClients(); // in flight
			await store.getAllOAuthClients(); // newer request commits 'new'

			resolveStale({
				data: [createOAuthClient({ id: 'old' })],
				count: 1,
				totals: { mine: 99 },
			});
			await staleCall;

			// the superseded response must not overwrite the newer selection
			expect(store.oauthClients.map((client) => client.id)).toEqual(['new']);
			expect(store.oauthClientTotals).toEqual({ mine: 1 });
		});
	});

	describe('setMcpAccessEnabled', () => {
		it.each([true, false])('syncs settings after setting MCP access to %s', async (enabled) => {
			const response = {
				mcpAccessEnabled: enabled,
				autoExposeNewWorkflows: false,
				preferencesEnabled: true,
				skillsEnabled: false,
			};
			const updateSpy = vi.spyOn(mcpApi, 'updateMcpSettings').mockResolvedValue(response);
			const settingsStore = useSettingsStore();
			const getModuleSettings = vi.spyOn(settingsStore, 'getModuleSettings').mockResolvedValue();
			settingsStore.moduleSettings.mcp = {
				mcpAccessEnabled: !enabled,
				mcpManagedByEnv: false,
				autoExposeNewWorkflows: false,
				preferencesEnabled: false,
				skillsEnabled: true,
				serverUrl: 'https://example.com/mcp',
			};

			const result = await store.setMcpAccessEnabled(enabled);

			expect(updateSpy).toHaveBeenCalledWith(expect.anything(), { mcpAccessEnabled: enabled });
			expect(result).toBe(enabled);
			expect(settingsStore.moduleSettings.mcp).toEqual({
				...response,
				mcpManagedByEnv: false,
				serverUrl: 'https://example.com/mcp',
			});
			expect(getModuleSettings).not.toHaveBeenCalled();
		});

		it('defaults sibling fields when no local settings exist yet', async () => {
			vi.spyOn(mcpApi, 'updateMcpSettings').mockResolvedValue({
				mcpAccessEnabled: true,
				autoExposeNewWorkflows: false,
				preferencesEnabled: true,
				skillsEnabled: false,
			});
			const settingsStore = useSettingsStore();
			settingsStore.moduleSettings.mcp = undefined;

			const result = await useMCPStore().setMcpAccessEnabled(true);

			expect(result).toBe(true);
			expect(settingsStore.moduleSettings.mcp).toEqual({
				mcpAccessEnabled: true,
				mcpManagedByEnv: false,
				autoExposeNewWorkflows: false,
				preferencesEnabled: true,
				skillsEnabled: false,
			});
		});
	});

	it('updates the extension setting without changing general Skills access', async () => {
		const response = {
			mcpAccessEnabled: true,
			autoExposeNewWorkflows: false,
			preferencesEnabled: true,
			skillsEnabled: true,
		};
		const updateSpy = vi.spyOn(mcpApi, 'updateMcpSettings').mockResolvedValue(response);
		const settingsStore = useSettingsStore();
		settingsStore.settings.activeModules = ['agents'];
		settingsStore.moduleSettings.mcp = {
			...response,
			skillsEnabled: false,
			mcpManagedByEnv: false,
		};

		expect(settingsStore.isSkillsEnabled).toBe(true);
		expect(store.skillsEnabled).toBe(false);
		await store.setSkillsEnabled(true);

		expect(updateSpy).toHaveBeenCalledWith(expect.anything(), { skillsEnabled: true });
		expect(store.skillsEnabled).toBe(true);
		expect(settingsStore.isSkillsEnabled).toBe(true);
	});

	describe('setPreferencesEnabled', () => {
		it('patches only preferencesEnabled and syncs every value from the response', async () => {
			const response = {
				mcpAccessEnabled: true,
				autoExposeNewWorkflows: false,
				preferencesEnabled: false,
				skillsEnabled: false,
			};
			const updateSpy = vi.spyOn(mcpApi, 'updateMcpSettings').mockResolvedValue(response);
			const settingsStore = useSettingsStore();
			settingsStore.moduleSettings.mcp = {
				mcpAccessEnabled: true,
				mcpManagedByEnv: false,
				autoExposeNewWorkflows: false,
				preferencesEnabled: true,
				skillsEnabled: false,
			};

			await useMCPStore().setPreferencesEnabled(false);

			expect(updateSpy).toHaveBeenCalledWith(expect.anything(), { preferencesEnabled: false });
			expect(settingsStore.moduleSettings.mcp).toEqual({ ...response, mcpManagedByEnv: false });
		});
	});
});
