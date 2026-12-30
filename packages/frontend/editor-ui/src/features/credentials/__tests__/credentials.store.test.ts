import { createPinia, setActivePinia } from 'pinia';
import { mock } from 'vitest-mock-extended';
import type { ICredentialType, INodeTypeDescription } from 'n8n-workflow';
import type { INodeUi } from '@/Interface';
import type { ICredentialsResponse } from '../credentials.types';
import * as credentialsApi from '../credentials.api';
import { useCredentialsStore } from '../credentials.store';

const mockRootStore = {
	restApiContext: { baseUrl: 'http://localhost:5678', sessionId: 'test-session' },
	baseUrl: 'http://localhost:5678',
};

const { useRootStore } = vi.hoisted(() => ({
	useRootStore: vi.fn(() => mockRootStore),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore,
}));

const { mockNodeTypesStore } = vi.hoisted(() => ({
	mockNodeTypesStore: {
		getNodeType: vi.fn(),
		getNodeVersions: vi.fn(() => [] as number[]),
	},
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: vi.fn(() => mockNodeTypesStore),
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: vi.fn(() => ({
		isEnterpriseFeatureEnabled: {
			sharing: true,
		},
	})),
}));

vi.mock('../credentials.api');
vi.mock('../credentials.ee.api');

describe('credentials.store', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
	});

	describe('isCredentialTypeTestable', () => {
		/**
		 * Registers one credential type backed by a versioned node, with `testedBy` on
		 * whichever versions `testedByOn` names.
		 */
		// Plain literals rather than `mock<T>` on purpose: an auto-mocked `test` property
		// is a truthy proxy, which would short-circuit the getter in every case.
		const credentialType = (overrides: Partial<ICredentialType>): ICredentialType => ({
			name: 'kafka',
			displayName: 'Kafka',
			properties: [],
			...overrides,
		});

		const setupVersionedNode = (versions: number[], testedByOn: number[]) => {
			const store = useCredentialsStore();
			store.setCredentialTypes([credentialType({ supportedNodes: ['kafka'] })]);

			mockNodeTypesStore.getNodeVersions.mockReturnValue(versions);
			mockNodeTypesStore.getNodeType.mockImplementation(
				(_name: string, version?: number) =>
					({
						credentials: [
							{
								name: 'kafka',
								...(version !== undefined && testedByOn.includes(version)
									? { testedBy: 'kafkaConnectionTest' }
									: {}),
							},
						],
					}) as INodeTypeDescription,
			);

			return store;
		};

		it('finds a test declared only on an older version, not just the newest', () => {
			// Regression guard: reading a single version hid Kafka's v1 test once v2 registered
			// without `testedBy`, silently disabling the on-save connection test.
			const store = setupVersionedNode([1, 2], [1]);

			expect(store.isCredentialTypeTestable('kafka')).toBe(true);
		});

		it('is false when no registered version declares a test', () => {
			const store = setupVersionedNode([1, 2], []);

			expect(store.isCredentialTypeTestable('kafka')).toBe(false);
		});

		it('is true when the credential type defines its own test, without consulting nodes', () => {
			const store = useCredentialsStore();
			store.setCredentialTypes([
				credentialType({ name: 'slackApi', test: { request: { url: '/test' } } }),
			]);

			expect(store.isCredentialTypeTestable('slackApi')).toBe(true);
			expect(mockNodeTypesStore.getNodeVersions).not.toHaveBeenCalled();
		});

		it('is false for an unknown credential type', () => {
			const store = useCredentialsStore();

			expect(store.isCredentialTypeTestable('nopeApi')).toBe(false);
		});
	});

	describe('testCredential', () => {
		it('marks the credential test as failed when the test request rejects', async () => {
			const store = useCredentialsStore();
			vi.mocked(credentialsApi.testCredential).mockRejectedValue(new Error('network error'));

			await expect(
				store.testCredential({ id: 'cred-1', name: 'My credential', type: 'slackApi' }),
			).rejects.toThrow('network error');

			expect(store.credentialTestResults.get('cred-1')).toBe('error');
		});
	});

	describe('getCredentialsByType', () => {
		it('groups the credentials of known types and ignores the other types', async () => {
			vi.mocked(credentialsApi.getAllCredentials).mockResolvedValue([
				{ id: '1', name: 'B', type: 'slackApi' },
				{ id: '2', name: 'A', type: 'slackApi' },
				{ id: '3', name: 'C', type: 'removedApi' },
				{ id: '4', name: 'D', type: 'constructor' },
			] as ICredentialsResponse[]);
			const store = useCredentialsStore();
			store.setCredentialTypes([
				{ name: 'slackApi', displayName: 'Slack', properties: [] },
				{ name: 'notionApi', displayName: 'Notion', properties: [] },
			]);

			await store.fetchAllCredentials();

			expect(store.getCredentialsByType('slackApi').map(({ name }) => name)).toEqual(['A', 'B']);
			for (const type of ['notionApi', 'removedApi', 'constructor']) {
				expect(store.getCredentialsByType(type)).toEqual([]);
			}
		});
	});

	describe('fetchAllCredentials', () => {
		it('should pass includeGlobal parameter to API when provided', async () => {
			const store = useCredentialsStore();

			const mockCredentials: ICredentialsResponse[] = [
				mock<ICredentialsResponse>({
					id: 'cred-1',
					name: 'Personal Credential',
					type: 'httpBasicAuth',
					isGlobal: false,
				}),
				mock<ICredentialsResponse>({
					id: 'cred-2',
					name: 'Global Credential',
					type: 'httpBasicAuth',
					isGlobal: true,
				}),
			];

			vi.spyOn(credentialsApi, 'getAllCredentials').mockResolvedValue(mockCredentials);

			await store.fetchAllCredentials({
				projectId: undefined,
				includeScopes: true,
				onlySharedWithMe: false,
				includeGlobal: true,
			});

			expect(credentialsApi.getAllCredentials).toHaveBeenCalledWith(mockRootStore.restApiContext, {
				filter: undefined,
				includeScopes: true,
				onlySharedWithMe: false,
				includeGlobal: true,
				includeRestrictions: false,
				externalSecretsStore: undefined,
			});
		});

		it('asks the API for restrictions when requested', async () => {
			const store = useCredentialsStore();
			vi.spyOn(credentialsApi, 'getAllCredentials').mockResolvedValue([]);

			await store.fetchAllCredentials({ includeRestrictions: true });

			expect(credentialsApi.getAllCredentials).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				expect.objectContaining({ includeRestrictions: true }),
			);
		});

		it('keeps the restrictions of the last fetch that asked for them', async () => {
			const store = useCredentialsStore();
			const restriction = {
				reason: 'typeRestricted' as const,
				restriction: { name: 'slackApi', available: false, scope: 'instance' as const },
			};
			const credential = (id: string, extra = {}) =>
				({ id, name: id, type: 'slackApi', ...extra }) as ICredentialsResponse;
			const getAll = vi.spyOn(credentialsApi, 'getAllCredentials');

			getAll.mockResolvedValueOnce([credential('cred-1', { restriction }), credential('cred-2')]);
			await store.fetchAllCredentials({ includeRestrictions: true });
			expect(store.restrictionsById).toEqual({ 'cred-1': restriction });

			getAll.mockResolvedValueOnce([credential('cred-1')]);
			await store.fetchAllCredentials();
			expect(store.restrictionsById).toEqual({ 'cred-1': restriction });

			getAll.mockResolvedValueOnce([credential('cred-1')]);
			await store.fetchAllCredentials({ includeRestrictions: true });
			expect(store.restrictionsById).toEqual({});
		});

		it('should pass includeGlobal as true when not provided', async () => {
			const store = useCredentialsStore();

			const mockCredentials: ICredentialsResponse[] = [
				mock<ICredentialsResponse>({
					id: 'cred-1',
					name: 'Personal Credential',
					type: 'httpBasicAuth',
					isGlobal: false,
				}),
			];

			vi.spyOn(credentialsApi, 'getAllCredentials').mockResolvedValue(mockCredentials);

			await store.fetchAllCredentials();

			expect(credentialsApi.getAllCredentials).toHaveBeenCalledWith(mockRootStore.restApiContext, {
				filter: undefined,
				includeScopes: true,
				onlySharedWithMe: false,
				includeGlobal: true,
				includeRestrictions: false,
				externalSecretsStore: undefined,
			});
		});

		it('should set credentials in store including global credentials', async () => {
			const store = useCredentialsStore();

			const mockCredentials: ICredentialsResponse[] = [
				mock<ICredentialsResponse>({
					id: 'cred-1',
					name: 'Personal Credential',
					type: 'httpBasicAuth',
					isGlobal: false,
				}),
				mock<ICredentialsResponse>({
					id: 'cred-2',
					name: 'Global Credential',
					type: 'httpBasicAuth',
					isGlobal: true,
				}),
			];

			vi.spyOn(credentialsApi, 'getAllCredentials').mockResolvedValue(mockCredentials);

			await store.fetchAllCredentials({
				projectId: undefined,
				includeScopes: true,
				onlySharedWithMe: false,
				includeGlobal: true,
			});

			expect(store.allCredentials).toHaveLength(2);
			expect(store.allCredentials.find((c) => c.id === 'cred-2')?.isGlobal).toBe(true);
		});
	});

	describe('fetchUsableCredentials', () => {
		const credential = (
			overrides: Partial<ICredentialsResponse> & Pick<ICredentialsResponse, 'id'>,
		): ICredentialsResponse =>
			mock<ICredentialsResponse>({
				name: `Credential ${overrides.id}`,
				type: 'httpBasicAuth',
				updatedAt: '2026-01-01T00:00:00.000Z',
				...overrides,
			});

		const inScope = credential({ id: 'in-scope', name: 'Project credential' });
		const outOfScope = credential({ id: 'out-of-scope', name: 'Personal credential' });

		it('populates the usable slice and flips the fetched flag', async () => {
			const store = useCredentialsStore();
			expect(store.hasFetchedUsableCredentials).toBe(false);

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);

			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			expect(credentialsApi.getUsableCredentials).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				{ workflowId: 'wf-1' },
			);
			expect(store.hasFetchedUsableCredentials).toBe(true);
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([inScope]);
			// The flat map keeps its existing replace semantics.
			expect(store.allCredentials).toEqual([inScope]);
		});

		it('does not treat the agent slice and the non-agent slice of a scope as interchangeable', async () => {
			const store = useCredentialsStore();

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ projectId: 'project-1' });

			expect(store.hasUsableCredentialsForScope({ projectId: 'project-1' })).toBe(true);
			expect(store.hasUsableCredentialsForScope({ projectId: 'project-1', forAgent: true })).toBe(
				false,
			);

			await store.fetchUsableCredentials({ projectId: 'project-1', forAgent: true });

			expect(credentialsApi.getUsableCredentials).toHaveBeenLastCalledWith(
				mockRootStore.restApiContext,
				{ projectId: 'project-1', forAgent: true },
			);
			expect(store.hasUsableCredentialsForScope({ projectId: 'project-1', forAgent: true })).toBe(
				true,
			);
			expect(store.hasUsableCredentialsForScope({ projectId: 'project-1' })).toBe(false);
		});

		it('reads an unfetched slice as empty rather than falling back to the flat map', async () => {
			const store = useCredentialsStore();

			vi.spyOn(credentialsApi, 'getAllCredentials').mockResolvedValue([outOfScope]);
			await store.fetchAllCredentials();

			expect(store.allCredentials).toEqual([outOfScope]);
			expect(store.hasFetchedUsableCredentials).toBe(false);
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([]);
		});

		it('keeps the usable slice when a later unscoped fetch widens the flat map', async () => {
			const store = useCredentialsStore();

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			vi.spyOn(credentialsApi, 'getAllCredentials').mockResolvedValue([inScope, outOfScope]);

			await store.fetchUsableCredentials({ projectId: 'project-1' });
			await store.fetchAllCredentials();

			expect(store.allCredentials).toHaveLength(2);
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([inScope]);
		});

		it('keeps the usable slice when the unscoped fetch resolved first', async () => {
			const store = useCredentialsStore();

			vi.spyOn(credentialsApi, 'getAllCredentials').mockResolvedValue([inScope, outOfScope]);
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);

			await store.fetchAllCredentials();
			await store.fetchUsableCredentials({ projectId: 'project-1' });

			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([inScope]);
		});

		it('returns an empty list for a type with no usable credentials', async () => {
			const store = useCredentialsStore();

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			expect(store.getUsableCredentialByType('unknownType')).toEqual([]);
		});

		it('never yields undefined entries for a node whose types are only partly usable', async () => {
			const store = useCredentialsStore();

			mockNodeTypesStore.getNodeType.mockReturnValue(
				mock<INodeTypeDescription>({
					credentials: [{ name: 'httpBasicAuth' }, { name: 'oAuth2Api' }],
				}),
			);
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			const credentials = store.allUsableCredentialsForNode(
				mock<INodeUi>({ type: 'n8n-nodes-base.httpRequest', typeVersion: 1 }),
			);

			expect(credentials).toEqual([inScope]);
		});

		it('drops the slice while a different scope is in flight', async () => {
			const store = useCredentialsStore();

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			let resolveSecond: (credentials: ICredentialsResponse[]) => void = () => {};
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockReturnValue(
				new Promise((resolve) => {
					resolveSecond = resolve;
				}),
			);
			const pending = store.fetchUsableCredentials({ workflowId: 'wf-2' });

			// The previous workflow's credentials must not stand in for the new scope.
			expect(store.hasFetchedUsableCredentials).toBe(false);
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([]);

			resolveSecond([outOfScope]);
			await pending;

			expect(store.hasFetchedUsableCredentials).toBe(true);
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([outOfScope]);
		});

		it('ignores a response for a scope that is no longer active', async () => {
			const store = useCredentialsStore();

			let resolveFirst: (credentials: ICredentialsResponse[]) => void = () => {};
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockReturnValueOnce(
				new Promise((resolve) => {
					resolveFirst = resolve;
				}),
			);
			const stale = store.fetchUsableCredentials({ workflowId: 'wf-1' });

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-2' });

			resolveFirst([outOfScope]);
			await stale;

			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([inScope]);
		});

		it('ignores an older response for the scope already loaded', async () => {
			const store = useCredentialsStore();

			// A refresh — the one a quick connect triggers, say — can overtake a fetch the
			// same scope started earlier; the newest answer has to win.
			let resolveFirst: (credentials: ICredentialsResponse[]) => void = () => {};
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockReturnValueOnce(
				new Promise((resolve) => {
					resolveFirst = resolve;
				}),
			);
			const stale = store.fetchUsableCredentials({ workflowId: 'wf-1' });

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope, outOfScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			resolveFirst([inScope]);
			await stale;

			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([outOfScope, inScope]);
		});

		it('keeps the slice when the same scope is fetched again', async () => {
			const store = useCredentialsStore();

			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			const pending = store.fetchUsableCredentials({ workflowId: 'wf-1' });

			expect(store.hasFetchedUsableCredentials).toBe(true);
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([inScope]);
			await pending;
		});

		it("keeps each scope's list after a different scope is fetched", async () => {
			const store = useCredentialsStore();
			const assistantScope = { workflowId: 'wf-1', forAssistant: true };

			expect(store.getUsableCredentialsForScope(assistantScope)).toBeUndefined();
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValueOnce([inScope]);
			await store.fetchUsableCredentials(assistantScope);
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValueOnce([inScope, outOfScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			expect(store.hasUsableCredentialsForScope(assistantScope)).toBe(false);
			expect(store.getUsableCredentialsForScope(assistantScope)).toEqual({ [inScope.id]: inScope });
			expect(store.getUsableCredentialsForScope({ workflowId: 'wf-1' })).toEqual({
				[inScope.id]: inScope,
				[outOfScope.id]: outOfScope,
			});
		});

		it("ignores an older response for a scope's cached list", async () => {
			const store = useCredentialsStore();
			let resolveFirst: (credentials: ICredentialsResponse[]) => void = () => {};
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockReturnValueOnce(
				new Promise((resolve) => {
					resolveFirst = resolve;
				}),
			);
			const stale = store.fetchUsableCredentials({ workflowId: 'wf-1' });
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValueOnce([outOfScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			resolveFirst([inScope]);
			await stale;

			expect(store.getUsableCredentialsForScope({ workflowId: 'wf-1' })).toEqual({
				[outOfScope.id]: outOfScope,
			});
		});

		it('removes a deleted credential from every cached list', async () => {
			const store = useCredentialsStore();
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope, outOfScope]);
			vi.spyOn(credentialsApi, 'deleteCredential').mockResolvedValue(true);
			await store.fetchUsableCredentials({ workflowId: 'wf-1', forAssistant: true });
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			await store.deleteCredential({ id: inScope.id });

			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([outOfScope]);
			expect(
				store.getUsableCredentialsForScope({ workflowId: 'wf-1', forAssistant: true }),
			).toEqual({ [outOfScope.id]: outOfScope });
		});

		it('reads the cached list of an earlier scope while it is fetched again', async () => {
			const store = useCredentialsStore();
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValueOnce([inScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValueOnce([outOfScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-2' });

			let resolveAgain: (credentials: ICredentialsResponse[]) => void = () => {};
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockReturnValueOnce(
				new Promise((resolve) => {
					resolveAgain = resolve;
				}),
			);
			const pending = store.fetchUsableCredentials({ workflowId: 'wf-1' });

			expect(store.hasUsableCredentialsForScope({ workflowId: 'wf-1' })).toBe(true);
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([inScope]);
			resolveAgain([inScope, outOfScope]);
			await pending;
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([outOfScope, inScope]);
		});

		it('updates the connection state in every cached list', async () => {
			const store = useCredentialsStore();
			vi.spyOn(credentialsApi, 'getUsableCredentials').mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ workflowId: 'wf-1', forAssistant: true });
			await store.fetchUsableCredentials({ workflowId: 'wf-1' });

			store.setConnectedByMe(inScope.id, false);

			expect(
				store.getUsableCredentialsForScope({ workflowId: 'wf-1', forAssistant: true })?.[
					inScope.id
				],
			).toMatchObject({ connectedByMe: false });
		});
	});

	describe('isWaitingForUsableCredentials', () => {
		const credential = (id: string) =>
			({ id, name: 'Same name', type: 'slackApi' }) as ICredentialsResponse;

		it('is true while a scope loads again and the list has another scope', async () => {
			const store = useCredentialsStore();
			vi.mocked(credentialsApi.getUsableCredentials)
				.mockResolvedValueOnce([credential('y')])
				.mockResolvedValueOnce([credential('x')]);
			await store.fetchUsableCredentials({ workflowId: 'b' });
			await store.fetchUsableCredentials({ workflowId: 'a' });

			const { promise, resolve } = Promise.withResolvers<ICredentialsResponse[]>();
			vi.mocked(credentialsApi.getUsableCredentials).mockReturnValueOnce(promise);
			const load = store.fetchUsableCredentials({ workflowId: 'b' });
			let done = false;
			const waiting = store.waitForUsableCredentials().then(() => {
				done = true;
			});

			expect(store.isWaitingForUsableCredentials).toBe(true);
			await Promise.resolve();
			expect(done).toBe(false);

			resolve([credential('y')]);
			await Promise.all([load, waiting]);
			expect(store.isWaitingForUsableCredentials).toBe(false);
			expect(Object.keys(store.state.credentials)).toEqual(['y']);
		});

		it('is false while the scope of the list refreshes', async () => {
			const store = useCredentialsStore();
			vi.mocked(credentialsApi.getUsableCredentials).mockResolvedValueOnce([]);
			await store.fetchUsableCredentials({ workflowId: 'a' });

			vi.mocked(credentialsApi.getUsableCredentials).mockReturnValueOnce(new Promise(() => {}));
			void store.fetchUsableCredentials({ workflowId: 'a' });

			expect(store.isWaitingForUsableCredentials).toBe(false);
		});

		it('is true before the request when the request waits', async () => {
			const store = useCredentialsStore();
			vi.mocked(credentialsApi.getUsableCredentials).mockResolvedValueOnce([]);
			const { promise, resolve } = Promise.withResolvers<void>();

			const load = store.fetchUsableCredentials({ workflowId: 'a' }, promise);
			expect(store.isWaitingForUsableCredentials).toBe(true);
			await Promise.resolve();
			expect(credentialsApi.getUsableCredentials).not.toHaveBeenCalled();

			resolve();
			await load;
			expect(credentialsApi.getUsableCredentials).toHaveBeenCalledTimes(1);
		});

		it('ends when the load fails', async () => {
			const store = useCredentialsStore();
			vi.mocked(credentialsApi.getUsableCredentials).mockRejectedValueOnce(new Error('failed'));

			await expect(store.fetchUsableCredentials({ workflowId: 'a' })).rejects.toThrow('failed');
			await expect(store.waitForUsableCredentials()).resolves.toBe(false);

			expect(store.isWaitingForUsableCredentials).toBe(false);
		});

		it('waits for the newest request', async () => {
			const store = useCredentialsStore();
			const second = Promise.withResolvers<ICredentialsResponse[]>();
			vi.mocked(credentialsApi.getUsableCredentials)
				.mockResolvedValueOnce([credential('old')])
				.mockReturnValueOnce(second.promise);
			const first = store.fetchUsableCredentials({ workflowId: 'a' });
			const refresh = store.fetchUsableCredentials({ workflowId: 'a' });
			const waiting = store.waitForUsableCredentials();

			await first;
			expect(store.isWaitingForUsableCredentials).toBe(true);

			second.resolve([credential('new')]);
			await refresh;
			await expect(waiting).resolves.toBe(true);
			expect(Object.keys(store.state.credentials)).toEqual(['new']);
		});
	});

	describe('refreshUsableCredentials', () => {
		const inScope = mock<ICredentialsResponse>({
			id: 'in-scope',
			name: 'A project credential',
			type: 'httpBasicAuth',
		});
		const connected = mock<ICredentialsResponse>({
			id: 'connected',
			name: 'B just connected',
			type: 'httpBasicAuth',
		});

		it('re-reads the scope the slice was last fetched for', async () => {
			const store = useCredentialsStore();

			const fetchSpy = vi
				.spyOn(credentialsApi, 'getUsableCredentials')
				.mockResolvedValue([inScope]);
			await store.fetchUsableCredentials({ projectId: 'project-1' });

			fetchSpy.mockResolvedValue([inScope, connected]);
			await store.refreshUsableCredentials();

			expect(fetchSpy).toHaveBeenLastCalledWith(mockRootStore.restApiContext, {
				projectId: 'project-1',
			});
			expect(store.getUsableCredentialByType('httpBasicAuth')).toEqual([inScope, connected]);
		});

		it('does nothing when no scoped fetch has happened', async () => {
			const store = useCredentialsStore();

			const fetchSpy = vi.spyOn(credentialsApi, 'getUsableCredentials');
			await store.refreshUsableCredentials();

			expect(fetchSpy).not.toHaveBeenCalled();
			expect(store.hasFetchedUsableCredentials).toBe(false);
		});
	});

	describe('createNewCredential', () => {
		it('passes pendingAuthorization through to the API', async () => {
			const store = useCredentialsStore();
			vi.spyOn(credentialsApi, 'createNewCredential').mockResolvedValue(
				mock<ICredentialsResponse>({ id: 'pending-1' }),
			);

			await store.createNewCredential(
				{ id: '', name: 'Pending account', type: 'slackOAuth2Api', data: {} },
				'project-123',
				undefined,
				{ skipStoreUpdate: true, pendingAuthorization: true },
			);

			expect(credentialsApi.createNewCredential).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				expect.objectContaining({ pendingAuthorization: true }),
			);
			expect(store.getCredentialById('pending-1')).toBeUndefined();
		});

		it.each(['Use for production reports', null])(
			'passes description %j as credential metadata',
			async (description) => {
				const store = useCredentialsStore();
				const credential = mock<ICredentialsResponse>({ id: 'new-cred', description });
				vi.mocked(credentialsApi.createNewCredential).mockResolvedValue(credential);

				await store.createNewCredential({
					id: '',
					name: 'Reporting account',
					type: 'httpBasicAuth',
					data: { user: 'reports' },
					description,
				});

				expect(credentialsApi.createNewCredential).toHaveBeenCalledExactlyOnceWith(
					mockRootStore.restApiContext,
					expect.objectContaining({ description, data: { user: 'reports' } }),
				);
				expect(store.getCredentialById(credential.id)?.description).toBe(description);
			},
		);

		it('should pass isGlobal parameter to API when creating credential', async () => {
			const store = useCredentialsStore();

			const mockCredential = mock<ICredentialsResponse>({
				id: 'new-cred-1',
				name: 'New Global Credential',
				type: 'httpBasicAuth',
				isGlobal: true,
			});

			vi.spyOn(credentialsApi, 'createNewCredential').mockResolvedValue(mockCredential);

			await store.createNewCredential(
				{
					id: 'new-cred-1',
					name: 'New Global Credential',
					type: 'httpBasicAuth',
					data: {},
					isGlobal: true,
				},
				'project-123',
			);

			expect(credentialsApi.createNewCredential).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				{
					name: 'New Global Credential',
					type: 'httpBasicAuth',
					data: {},
					projectId: 'project-123',
					uiContext: undefined,
					isGlobal: true,
				},
			);
		});

		it('should create non-global credential when isGlobal is false', async () => {
			const store = useCredentialsStore();

			const mockCredential = mock<ICredentialsResponse>({
				id: 'new-cred-2',
				name: 'New Personal Credential',
				type: 'httpBasicAuth',
				isGlobal: false,
			});

			vi.spyOn(credentialsApi, 'createNewCredential').mockResolvedValue(mockCredential);

			await store.createNewCredential(
				{
					id: 'new-cred-2',
					name: 'New Personal Credential',
					type: 'httpBasicAuth',
					data: {},
					isGlobal: false,
				},
				'project-123',
			);

			expect(credentialsApi.createNewCredential).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				{
					name: 'New Personal Credential',
					type: 'httpBasicAuth',
					data: {},
					projectId: 'project-123',
					uiContext: undefined,
					isGlobal: false,
				},
			);
		});

		it('should create credential without isGlobal when not provided', async () => {
			const store = useCredentialsStore();

			const mockCredential = mock<ICredentialsResponse>({
				id: 'new-cred-3',
				name: 'New Credential',
				type: 'httpBasicAuth',
			});

			vi.spyOn(credentialsApi, 'createNewCredential').mockResolvedValue(mockCredential);

			await store.createNewCredential(
				{
					id: 'new-cred-3',
					name: 'New Credential',
					type: 'httpBasicAuth',
					data: {},
				},
				'project-123',
			);

			expect(credentialsApi.createNewCredential).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				{
					name: 'New Credential',
					type: 'httpBasicAuth',
					data: {},
					projectId: 'project-123',
					uiContext: undefined,
					isGlobal: undefined,
				},
			);
		});
	});

	describe('updateCredential', () => {
		it.each(['Use for production reports', null])(
			'passes description %j in the update request',
			async (description) => {
				const store = useCredentialsStore();
				const credential = mock<ICredentialsResponse>({ id: 'cred-1', description });
				vi.mocked(credentialsApi.updateCredential).mockResolvedValue(credential);

				await store.updateCredential({
					id: credential.id,
					data: {
						id: credential.id,
						name: 'Reporting account',
						type: 'httpBasicAuth',
						data: { user: 'reports' },
						description,
					},
				});

				expect(credentialsApi.updateCredential).toHaveBeenCalledExactlyOnceWith(
					mockRootStore.restApiContext,
					credential.id,
					expect.objectContaining({ description, data: { user: 'reports' } }),
				);
			},
		);
	});

	describe('setCredentialSharedWith', () => {
		it('should pass isGlobal parameter when setting credential sharing', async () => {
			const store = useCredentialsStore();
			const credentialsEeApi = await import('../credentials.ee.api');

			// Initialize the store with a credential
			store.state.credentials = {
				'cred-1': mock<ICredentialsResponse>({
					id: 'cred-1',
					name: 'Test Credential',
					type: 'httpBasicAuth',
					sharedWithProjects: [],
				}),
			};

			vi.spyOn(credentialsEeApi, 'setCredentialSharedWith').mockResolvedValue(
				mock<ICredentialsResponse>({ id: 'cred-1' }),
			);

			await store.setCredentialSharedWith({
				credentialId: 'cred-1',
				sharedWithProjects: [
					{
						id: 'project-1',
						name: 'Project 1',
						type: 'team',
						icon: null,
						createdAt: '2024-01-01T00:00:00.000Z',
						updatedAt: '2024-01-01T00:00:00.000Z',
					},
				],
				isGlobal: true,
			});

			expect(credentialsEeApi.setCredentialSharedWith).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				'cred-1',
				{
					shareWithIds: ['project-1'],
				},
			);
		});

		it('should update credential state with new sharing settings', async () => {
			const store = useCredentialsStore();
			const credentialsEeApi = await import('../credentials.ee.api');

			const initialCredential = mock<ICredentialsResponse>({
				id: 'cred-1',
				name: 'Test Credential',
				type: 'httpBasicAuth',
				sharedWithProjects: [],
			});

			store.state.credentials = {
				'cred-1': initialCredential,
			};

			vi.spyOn(credentialsEeApi, 'setCredentialSharedWith').mockResolvedValue(
				mock<ICredentialsResponse>({ id: 'cred-1' }),
			);

			const newSharing = [
				{
					id: 'project-1',
					name: 'Project 1',
					type: 'team' as const,
					icon: null,
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-01T00:00:00.000Z',
				},
				{
					id: 'project-2',
					name: 'Project 2',
					type: 'team' as const,
					icon: null,
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-01T00:00:00.000Z',
				},
			];

			await store.setCredentialSharedWith({
				credentialId: 'cred-1',
				sharedWithProjects: newSharing,
			});

			expect(store.state.credentials['cred-1']?.sharedWithProjects).toEqual(newSharing);
		});
	});

	describe('disconnectMyConnection', () => {
		it('calls the API and flips connectedByMe to false locally', async () => {
			const store = useCredentialsStore();
			store.state.credentials = {
				'cred-1': mock<ICredentialsResponse>({
					id: 'cred-1',
					name: 'My OAuth',
					type: 'oAuth2Api',
					isResolvable: true,
					connectedByMe: true,
				}),
			};
			vi.spyOn(credentialsApi, 'disconnectMyConnection').mockResolvedValue(undefined);

			await store.disconnectMyConnection({ id: 'cred-1' });

			expect(credentialsApi.disconnectMyConnection).toHaveBeenCalledWith(
				mockRootStore.restApiContext,
				'cred-1',
			);
			expect(store.state.credentials['cred-1']?.connectedByMe).toBe(false);
		});

		it('leaves state untouched when the credential is not in the store', async () => {
			const store = useCredentialsStore();
			store.state.credentials = {};
			vi.spyOn(credentialsApi, 'disconnectMyConnection').mockResolvedValue(undefined);

			await store.disconnectMyConnection({ id: 'missing' });

			expect(store.state.credentials).toEqual({});
		});
	});
});
