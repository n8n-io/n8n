import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useUsersStore } from '@n8n/stores/users.store';
import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import { InstanceAiMcpConnection, useInstanceAiMcpStore } from '../instanceAiMcp.store';
import { useMcpServerConnect } from './useMcpServerConnect';

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal<object>()),
	i18n: { baseText: (key: string) => key },
}));

const { mockShowMessage } = vi.hoisted(() => ({ mockShowMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: mockShowMessage, showError: vi.fn() }),
}));

const { mockCanQuickConnect, mockCreateAndAuthorize } = vi.hoisted(() => ({
	mockCanQuickConnect: vi.fn(),
	mockCreateAndAuthorize: vi.fn(),
}));
vi.mock('@/features/credentials/composables/useCredentialOAuth', () => ({
	useCredentialOAuth: () => ({
		canOAuthCredentialQuickConnect: mockCanQuickConnect,
		createAndAuthorize: mockCreateAndAuthorize,
	}),
}));

const credentialCreatedListeners = new Set<(credential: ICredentialsResponse) => void>();
vi.mock('@/features/credentials/credentials.store', async (importOriginal) => ({
	...(await importOriginal<object>()),
	listenForCredentialChanges: ({
		onCredentialCreated,
	}: {
		onCredentialCreated?: (credential: ICredentialsResponse) => void;
	}) => {
		if (onCredentialCreated) credentialCreatedListeners.add(onCredentialCreated);
		return () => {
			if (onCredentialCreated) credentialCreatedListeners.delete(onCredentialCreated);
		};
	},
}));

function emitCredentialCreated(id: string, type = 'linearMcpOAuth2Api'): void {
	for (const listener of [...credentialCreatedListeners]) {
		listener({ id, type } as ICredentialsResponse);
	}
}

const makeConnection = (overrides: Partial<InstanceAiMcpConnection> = {}) =>
	({
		id: 'conn-1',
		serverSlug: 'linear',
		credentialId: 'cred-1',
		credentialType: 'linearMcpOAuth2Api',
		...overrides,
	}) as InstanceAiMcpConnection;

const linear = { slug: 'linear', title: 'Linear', credentialType: 'linearMcpOAuth2Api' };

describe('useMcpServerConnect', () => {
	let mcpStore: ReturnType<typeof mockedStore<typeof useInstanceAiMcpStore>>;
	let uiStore: ReturnType<typeof useUIStore>;

	async function closeCredentialModal(): Promise<void> {
		uiStore.closeModal(CREDENTIAL_EDIT_MODAL_KEY);
		await flushPromises();
	}

	async function startConnect(): Promise<{ connecting: Promise<string | null> }> {
		const connecting = useMcpServerConnect().connectServer(linear);
		await flushPromises();
		return { connecting };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		credentialCreatedListeners.clear();
		setActivePinia(createTestingPinia({ stubActions: false }));

		uiStore = useUIStore();
		mcpStore = mockedStore(useInstanceAiMcpStore);
		mcpStore.connect.mockResolvedValue(makeConnection({ id: 'conn-new' }));
		mcpStore.updateConnection.mockResolvedValue(makeConnection({ id: 'conn-1' }));
		mockCanQuickConnect.mockReturnValue(false);

		const usersStore = useUsersStore();
		usersStore.usersById = {
			'user-1': { id: 'user-1', firstName: 'Jan', lastName: 'Doe' } as IUser,
		};
		usersStore.currentUserId = 'user-1';
	});

	afterEach(async () => {
		vi.useRealTimers();
		await closeCredentialModal();
	});

	describe('connectWithCredential', () => {
		it('creates a connection when the server has none', async () => {
			const { connectWithCredential } = useMcpServerConnect();

			await expect(connectWithCredential('linear', 'cred-1')).resolves.toBe('conn-new');

			expect(mcpStore.connect).toHaveBeenCalledWith({
				serverSlug: 'linear',
				credentialId: 'cred-1',
			});
			expect(mcpStore.updateConnection).not.toHaveBeenCalled();
			expect(mockShowMessage).toHaveBeenCalledWith({
				type: 'success',
				title: 'instanceAi.mcp.success.connect',
			});
		});

		it('swaps the credential when a connection already exists', async () => {
			mcpStore.connections = [makeConnection({ id: 'conn-1', credentialId: 'cred-old' })];
			const { connectWithCredential } = useMcpServerConnect();

			await expect(connectWithCredential('linear', 'cred-new')).resolves.toBe('conn-1');

			expect(mcpStore.connect).not.toHaveBeenCalled();
			expect(mcpStore.updateConnection).toHaveBeenCalledWith('conn-1', {
				credentialId: 'cred-new',
			});
			expect(mockShowMessage).toHaveBeenCalledWith({
				type: 'success',
				title: 'instanceAi.mcp.settings.saved',
			});
		});

		it('does nothing when the connection already uses that credential', async () => {
			mcpStore.connections = [makeConnection({ id: 'conn-1', credentialId: 'cred-1' })];
			const { connectWithCredential } = useMcpServerConnect();

			await expect(connectWithCredential('linear', 'cred-1')).resolves.toBeNull();

			expect(mcpStore.updateConnection).not.toHaveBeenCalled();
			expect(mockShowMessage).not.toHaveBeenCalled();
		});

		it('reports failure without a success message when the request fails', async () => {
			mcpStore.connect.mockResolvedValue(null);
			const { connectWithCredential } = useMcpServerConnect();

			await expect(connectWithCredential('linear', 'cred-1')).resolves.toBeNull();

			expect(mockShowMessage).not.toHaveBeenCalled();
		});
	});

	describe('saveConnection', () => {
		const toolPermissions = { categories: { read: 'blocked', write: 'require_approval' } } as const;

		it('creates a connection with the given tool permissions', async () => {
			const { saveConnection } = useMcpServerConnect();

			await expect(
				saveConnection({
					serverSlug: 'linear',
					credentialId: 'cred-1',
					toolPermissions,
				}),
			).resolves.toEqual(makeConnection({ id: 'conn-new' }));

			expect(mcpStore.updateConnection).not.toHaveBeenCalled();
			expect(mcpStore.connect).toHaveBeenCalledWith({
				serverSlug: 'linear',
				credentialId: 'cred-1',
				toolPermissions,
			});
			expect(mockShowMessage).toHaveBeenCalledWith({
				type: 'success',
				title: 'instanceAi.mcp.success.connect',
			});
		});

		describe('for a server with a saved connection', () => {
			const savedPermissions = { categories: { read: 'always_allow', write: 'blocked' } } as const;
			const savedConnection = () =>
				makeConnection({
					id: 'conn-1',
					credentialId: 'cred-1',
					toolPermissions: savedPermissions,
				});

			function trackLockDuringUpdate(isConnectLocked: (slug: string) => boolean) {
				const state = { lockedWhileSaving: false };
				mcpStore.updateConnection.mockImplementation(async () => {
					state.lockedWhileSaving = isConnectLocked('linear');
					return makeConnection({ id: 'conn-1' });
				});
				return state;
			}

			beforeEach(() => {
				mcpStore.connections = [savedConnection()];
			});

			it('sends the credential and the permissions when both changed, and locks the server', async () => {
				const { saveConnection, isConnectLocked } = useMcpServerConnect();
				const lock = trackLockDuringUpdate(isConnectLocked);

				await saveConnection({
					serverSlug: 'linear',
					credentialId: 'cred-new',
					toolPermissions,
				});

				expect(mcpStore.connect).not.toHaveBeenCalled();
				expect(mcpStore.updateConnection).toHaveBeenCalledWith('conn-1', {
					credentialId: 'cred-new',
					toolPermissions,
				});
				expect(lock.lockedWhileSaving).toBe(true);
				expect(isConnectLocked('linear')).toBe(false);
				expect(mockShowMessage).toHaveBeenCalledWith({
					type: 'success',
					title: 'instanceAi.mcp.settings.saved',
				});
			});

			it('sends only the permissions when the credential is the same, and does not lock the server', async () => {
				const { saveConnection, isConnectLocked } = useMcpServerConnect();
				const lock = trackLockDuringUpdate(isConnectLocked);
				lock.lockedWhileSaving = true;

				await saveConnection({
					serverSlug: 'linear',
					credentialId: 'cred-1',
					toolPermissions,
				});

				expect(mcpStore.updateConnection).toHaveBeenCalledWith('conn-1', { toolPermissions });
				expect(lock.lockedWhileSaving).toBe(false);
			});

			it('sends only the credential when the permissions are deeply equal', async () => {
				const { saveConnection } = useMcpServerConnect();

				await saveConnection({
					serverSlug: 'linear',
					credentialId: 'cred-new',
					toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
				});

				expect(mcpStore.updateConnection).toHaveBeenCalledWith('conn-1', {
					credentialId: 'cred-new',
				});
			});

			it('sends nothing but still reports success when nothing changed', async () => {
				const { saveConnection } = useMcpServerConnect();

				await expect(
					saveConnection({
						serverSlug: 'linear',
						credentialId: 'cred-1',
						toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
					}),
				).resolves.toEqual(savedConnection());

				expect(mcpStore.updateConnection).not.toHaveBeenCalled();
				expect(mockShowMessage).toHaveBeenCalledWith({
					type: 'success',
					title: 'instanceAi.mcp.settings.saved',
				});
			});
		});

		it('returns null without a success message when creating fails', async () => {
			mcpStore.connect.mockResolvedValue(null);
			const { saveConnection } = useMcpServerConnect();

			await expect(
				saveConnection({ serverSlug: 'linear', credentialId: 'cred-1', toolPermissions }),
			).resolves.toBeNull();

			expect(mockShowMessage).not.toHaveBeenCalled();
		});

		it('returns null without a success message when updating fails', async () => {
			mcpStore.connections = [makeConnection({ id: 'conn-1', credentialId: 'cred-old' })];
			mcpStore.updateConnection.mockResolvedValue(null);
			const { saveConnection } = useMcpServerConnect();

			await expect(
				saveConnection({ serverSlug: 'linear', credentialId: 'cred-1', toolPermissions }),
			).resolves.toBeNull();

			expect(mockShowMessage).not.toHaveBeenCalled();
		});

		it('keeps the saved permissions of a connection when none are given', async () => {
			mcpStore.connections = [makeConnection({ id: 'conn-1', credentialId: 'cred-old' })];
			const { saveConnection } = useMcpServerConnect();

			await saveConnection({ serverSlug: 'linear', credentialId: 'cred-new' });

			expect(mcpStore.updateConnection).toHaveBeenCalledWith('conn-1', {
				credentialId: 'cred-new',
			});
		});
	});

	describe('connectServer', () => {
		it('authorizes in place for a quick-connect OAuth credential type', async () => {
			mockCanQuickConnect.mockReturnValue(true);
			mockCreateAndAuthorize.mockResolvedValue({ id: 'cred-new' });

			await expect(useMcpServerConnect().connectServer(linear)).resolves.toBe('conn-new');

			expect(mockCreateAndAuthorize).toHaveBeenCalledWith('linearMcpOAuth2Api', undefined, {
				suggestedName: 'Linear MCP (Jan D)',
				onAuthorizationStarted: expect.any(Function),
			});
			expect(uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY].open).toBe(false);
		});

		it('hands a selected credential to a custom handler without saving it', async () => {
			mockCanQuickConnect.mockReturnValue(true);
			mockCreateAndAuthorize.mockResolvedValue({
				id: 'cred-new',
				type: 'linearMcpOAuth2Api',
			});
			const onCredentialSelected = vi.fn().mockResolvedValue('linear');

			await expect(useMcpServerConnect().connectServer(linear, onCredentialSelected)).resolves.toBe(
				'linear',
			);

			expect(onCredentialSelected).toHaveBeenCalledWith('linear', 'cred-new', 'linearMcpOAuth2Api');
			expect(mcpStore.connect).not.toHaveBeenCalled();
			expect(mcpStore.updateConnection).not.toHaveBeenCalled();
		});

		it('reopens one OAuth attempt after the two-second lock', async () => {
			vi.useFakeTimers();
			let finishAttempt: ((credential: { id: string }) => void) | undefined;
			const reopen = vi.fn();
			mockCanQuickConnect.mockReturnValue(true);
			mockCreateAndAuthorize
				.mockReturnValueOnce(
					new Promise<{ id: string }>((resolve) => {
						finishAttempt = resolve;
					}),
				)
				.mockResolvedValue(null);
			const { connectServer, isConnectLocked } = useMcpServerConnect();
			const connecting = connectServer(linear);
			mockCreateAndAuthorize.mock.calls[0]?.[2]?.onAuthorizationStarted(reopen);

			const concurrent = connectServer(linear);
			expect(reopen).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1999);
			void connectServer(linear);
			expect(reopen).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			void connectServer(linear);
			expect(reopen).toHaveBeenCalledOnce();
			expect(isConnectLocked(linear.slug)).toBe(true);
			void connectServer(linear);
			expect(reopen).toHaveBeenCalledOnce();
			await vi.advanceTimersByTimeAsync(2000);
			void connectServer(linear);
			expect(reopen).toHaveBeenCalledTimes(2);
			expect(mockCreateAndAuthorize).toHaveBeenCalledOnce();

			finishAttempt?.({ id: 'cred-new' });
			await expect(connecting).resolves.toBe('conn-new');
			await expect(concurrent).resolves.toBe('conn-new');
			expect(mcpStore.connect).toHaveBeenCalledOnce();
			expect(isConnectLocked(linear.slug)).toBe(false);
			await connectServer(linear);
			expect(mockCreateAndAuthorize).toHaveBeenCalledTimes(2);
		});

		it('ignores the OAuth result after another credential wins', async () => {
			mockCanQuickConnect.mockReturnValue(true);
			let finishAttempt: ((credential: { id: string }) => void) | undefined;
			mockCreateAndAuthorize.mockReturnValue(
				new Promise<{ id: string }>((resolve) => {
					finishAttempt = resolve;
				}),
			);
			const { connectServer, ignorePendingConnectResult } = useMcpServerConnect();
			const connecting = connectServer(linear);

			ignorePendingConnectResult(linear.slug);
			finishAttempt?.({ id: 'cred-new' });

			await expect(connecting).resolves.toBeNull();
			expect(mcpStore.connect).not.toHaveBeenCalled();
		});

		it('keeps the credential request locked when an ignored OAuth attempt settles', async () => {
			let finishAuthorization: ((credential: { id: string }) => void) | undefined;
			let finishConnection: ((connection: InstanceAiMcpConnection) => void) | undefined;
			const reopen = vi.fn();
			mockCanQuickConnect.mockReturnValue(true);
			mockCreateAndAuthorize.mockReturnValue(
				new Promise<{ id: string }>((resolve) => {
					finishAuthorization = resolve;
				}),
			);
			mcpStore.connect.mockReturnValue(
				new Promise<InstanceAiMcpConnection>((resolve) => {
					finishConnection = resolve;
				}),
			);
			const { connectServer, connectWithCredential, ignorePendingConnectResult, isConnectLocked } =
				useMcpServerConnect();
			const oauthAttempt = connectServer(linear);
			mockCreateAndAuthorize.mock.calls[0]?.[2]?.onAuthorizationStarted(reopen);

			ignorePendingConnectResult(linear.slug);
			const credentialConnect = connectWithCredential(linear.slug, 'cred-existing');
			expect(isConnectLocked(linear.slug)).toBe(true);
			const concurrent = connectServer(linear);
			expect(reopen).not.toHaveBeenCalled();

			finishAuthorization?.({ id: 'cred-oauth' });

			await expect(oauthAttempt).resolves.toBeNull();
			await expect(concurrent).resolves.toBeNull();
			expect(isConnectLocked(linear.slug)).toBe(true);
			expect(mcpStore.connect).toHaveBeenCalledOnce();

			finishConnection?.(makeConnection({ id: 'conn-new', credentialId: 'cred-existing' }));
			await expect(credentialConnect).resolves.toBe('conn-new');
			expect(isConnectLocked(linear.slug)).toBe(false);
		});

		it('resumes the ignored OAuth attempt instead of starting another one', async () => {
			mockCanQuickConnect.mockReturnValue(true);
			let finishAttempt: ((credential: { id: string }) => void) | undefined;
			const reopen = vi.fn();
			mockCreateAndAuthorize.mockReturnValue(
				new Promise<{ id: string }>((resolve) => {
					finishAttempt = resolve;
				}),
			);
			const { connectServer, ignorePendingConnectResult } = useMcpServerConnect();
			const connecting = connectServer(linear);
			mockCreateAndAuthorize.mock.calls[0]?.[2]?.onAuthorizationStarted(reopen);

			ignorePendingConnectResult(linear.slug);
			const resumed = connectServer(linear);
			expect(reopen).toHaveBeenCalledOnce();
			expect(mockCreateAndAuthorize).toHaveBeenCalledOnce();
			finishAttempt?.({ id: 'cred-new' });

			await expect(connecting).resolves.toBe('conn-new');
			await expect(resumed).resolves.toBe('conn-new');
			expect(mcpStore.connect).toHaveBeenCalledOnce();
		});

		it('keeps the server locked while the MCP connection request is pending', async () => {
			vi.useFakeTimers();
			let finishConnection: ((connection: InstanceAiMcpConnection) => void) | undefined;
			mockCanQuickConnect.mockReturnValue(true);
			mockCreateAndAuthorize.mockResolvedValue({ id: 'cred-new' });
			mcpStore.connect.mockReturnValue(
				new Promise<InstanceAiMcpConnection>((resolve) => {
					finishConnection = resolve;
				}),
			);
			const { connectServer, isConnectLocked } = useMcpServerConnect();
			const connecting = connectServer(linear);
			await flushPromises();

			await vi.advanceTimersByTimeAsync(5000);
			expect(isConnectLocked(linear.slug)).toBe(true);
			const concurrent = connectServer(linear);
			expect(mockCreateAndAuthorize).toHaveBeenCalledOnce();

			finishConnection?.(makeConnection({ id: 'conn-new', credentialId: 'cred-new' }));
			await expect(connecting).resolves.toBe('conn-new');
			await expect(concurrent).resolves.toBe('conn-new');
			expect(isConnectLocked(linear.slug)).toBe(false);
		});

		it('stops when the user aborts the OAuth flow', async () => {
			mockCanQuickConnect.mockReturnValue(true);
			mockCreateAndAuthorize.mockResolvedValue(null);

			await expect(useMcpServerConnect().connectServer(linear)).resolves.toBeNull();

			expect(mcpStore.connect).not.toHaveBeenCalled();
		});

		it('opens the credential modal for the server credential type', async () => {
			await startConnect();

			expect(uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY]).toMatchObject({
				open: true,
				activeId: 'linearMcpOAuth2Api',
				suggestedName: 'Linear MCP (Jan D)',
			});
		});

		it('opens the authentication selector when the server supports multiple credential types', async () => {
			mockCanQuickConnect.mockReturnValue(true);
			const connecting = useMcpServerConnect().connectServer({
				slug: 'git-hub',
				title: 'GitHub',
				credentialType: 'githubOAuth2Api',
				credentialTypes: ['githubOAuth2Api', 'githubApi'],
			});
			await flushPromises();

			expect(uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY]).toMatchObject({
				open: true,
				activeId: 'githubOAuth2Api',
				showAuthSelector: true,
				suggestedName: 'GitHub MCP (Jan D)',
				contextNode: {
					name: 'git-hub',
					type: '@n8n/mcp-registry.gitHub',
					typeVersion: 1.1,
				},
			});
			expect(mockCreateAndAuthorize).not.toHaveBeenCalled();

			emitCredentialCreated('cred-new', 'githubApi');
			await closeCredentialModal();

			expect(mcpStore.connect).toHaveBeenCalledWith({
				serverSlug: 'git-hub',
				credentialId: 'cred-new',
			});
			await expect(connecting).resolves.toBe('conn-new');
		});

		it('rejects and stops listening when the credential modal fails to open', async () => {
			vi.spyOn(uiStore, 'openNewCredential').mockImplementation(() => {
				throw new Error('modal unavailable');
			});

			await expect(useMcpServerConnect().connectServer(linear)).rejects.toThrow(
				'modal unavailable',
			);

			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(mcpStore.connect).not.toHaveBeenCalled();
		});
	});

	describe('credential edit modal reconciliation', () => {
		it('refreshes connections using an edited credential when the modal closes', async () => {
			mcpStore.connections = [
				makeConnection({ id: 'conn-1', credentialId: 'cred-1' }),
				makeConnection({ id: 'conn-2', credentialId: 'cred-2' }),
			];
			const adapter = useMcpServerConnect().createCredentialAdapter(vi.fn());

			adapter.openExistingCredential('cred-1');
			await closeCredentialModal();

			expect(mcpStore.fetchConnectionTools).toHaveBeenCalledOnce();
			expect(mcpStore.fetchConnectionTools).toHaveBeenCalledWith('conn-1');
		});

		it('does not refresh connections removed while the modal is open', async () => {
			mcpStore.connections = [makeConnection()];
			const adapter = useMcpServerConnect().createCredentialAdapter(vi.fn());

			adapter.openExistingCredential('cred-1');
			mcpStore.connections = [];
			await closeCredentialModal();

			expect(mcpStore.fetchConnectionTools).not.toHaveBeenCalled();
		});

		it('connects the credential the user created', async () => {
			const { connecting } = await startConnect();

			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(mcpStore.connect).toHaveBeenCalledWith({
				serverSlug: 'linear',
				credentialId: 'cred-new',
			});
			await expect(connecting).resolves.toBe('conn-new');
		});

		it('hands the created credential to a custom handler without saving it', async () => {
			const onCredentialSelected = vi.fn().mockResolvedValue('linear');
			const connecting = useMcpServerConnect().connectServer(linear, onCredentialSelected);
			await flushPromises();

			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(onCredentialSelected).toHaveBeenCalledWith('linear', 'cred-new', 'linearMcpOAuth2Api');
			expect(mcpStore.connect).not.toHaveBeenCalled();
			expect(mcpStore.updateConnection).not.toHaveBeenCalled();
			await expect(connecting).resolves.toBe('linear');
		});

		it('hands the credential to the handler of the latest caller', async () => {
			const staleHandler = vi.fn().mockResolvedValue('stale');
			const latestHandler = vi.fn().mockResolvedValue('latest');
			const { connectServer } = useMcpServerConnect();
			const first = connectServer(linear, staleHandler);
			await flushPromises();
			const reopened = connectServer(linear, latestHandler);

			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(staleHandler).not.toHaveBeenCalled();
			expect(latestHandler).toHaveBeenCalledWith('linear', 'cred-new', 'linearMcpOAuth2Api');
			await expect(first).resolves.toBe('latest');
			await expect(reopened).resolves.toBe('latest');
		});

		it('ignores a credential created for another type', async () => {
			const { connecting } = await startConnect();

			emitCredentialCreated('cred-other', 'slackApi');
			await closeCredentialModal();

			expect(mcpStore.connect).not.toHaveBeenCalled();
			await expect(connecting).resolves.toBeNull();
		});

		it('does nothing when the user cancels without creating a credential', async () => {
			const { connecting } = await startConnect();

			await closeCredentialModal();

			expect(mcpStore.connect).not.toHaveBeenCalled();
			expect(mockShowMessage).not.toHaveBeenCalled();
			await expect(connecting).resolves.toBeNull();
		});

		it('swaps the credential when the server is already connected', async () => {
			mcpStore.connections = [makeConnection({ id: 'conn-1', credentialId: 'cred-old' })];
			const { connecting } = await startConnect();

			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(mcpStore.connect).not.toHaveBeenCalled();
			expect(mcpStore.updateConnection).toHaveBeenCalledWith('conn-1', {
				credentialId: 'cred-new',
			});
			await expect(connecting).resolves.toBe('conn-1');
		});

		it('does nothing when no attempt is pending', async () => {
			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(mcpStore.connect).not.toHaveBeenCalled();
		});

		it('only reconciles once per attempt', async () => {
			await startConnect();

			emitCredentialCreated('cred-new');
			await closeCredentialModal();
			await closeCredentialModal();

			expect(mcpStore.connect).toHaveBeenCalledTimes(1);
		});

		it('finishes an attempt whose surface was torn down while the modal was open', async () => {
			let connecting: Promise<string | null> | undefined;
			const scope = effectScope();
			scope.run(() => {
				connecting = useMcpServerConnect().connectServer(linear);
			});
			await flushPromises();

			scope.stop();

			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(mcpStore.connect).toHaveBeenCalledWith({
				serverSlug: 'linear',
				credentialId: 'cred-new',
			});
			await expect(connecting).resolves.toBe('conn-new');
		});

		it('shares one attempt when the same server is connected twice', async () => {
			const { connectServer } = useMcpServerConnect();
			const first = connectServer(linear);
			const second = connectServer(linear);
			await flushPromises();

			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			expect(mcpStore.connect).toHaveBeenCalledTimes(1);
			await expect(first).resolves.toBe('conn-new');
			await expect(second).resolves.toBe('conn-new');
		});

		it('keeps sharing a manual credential attempt after two seconds', async () => {
			vi.useFakeTimers();
			const { connectServer } = useMcpServerConnect();
			const first = connectServer(linear);
			await vi.advanceTimersByTimeAsync(2000);
			const second = connectServer(linear);

			expect(credentialCreatedListeners.size).toBe(1);

			emitCredentialCreated('cred-new');
			await closeCredentialModal();
			await expect(first).resolves.toBe('conn-new');
			await expect(second).resolves.toBe('conn-new');
		});

		it('starts a fresh attempt after the previous one settled', async () => {
			const { connectServer } = useMcpServerConnect();
			const cancelled = connectServer(linear);
			await flushPromises();
			await closeCredentialModal();
			await expect(cancelled).resolves.toBeNull();

			const retried = connectServer(linear);
			await flushPromises();
			emitCredentialCreated('cred-new');
			await closeCredentialModal();

			await expect(retried).resolves.toBe('conn-new');
		});

		it('keeps concurrent attempts for different servers apart', async () => {
			const { connectServer } = useMcpServerConnect();
			const connectingLinear = connectServer(linear);
			const connectingNotion = connectServer({
				slug: 'notion',
				title: 'Notion',
				credentialType: 'notionMcpOAuth2Api',
			});
			await flushPromises();

			emitCredentialCreated('cred-notion', 'notionMcpOAuth2Api');
			await closeCredentialModal();

			expect(mcpStore.connect).toHaveBeenCalledTimes(1);
			expect(mcpStore.connect).toHaveBeenCalledWith({
				serverSlug: 'notion',
				credentialId: 'cred-notion',
			});
			await expect(connectingLinear).resolves.toBeNull();
			await expect(connectingNotion).resolves.toBe('conn-new');
		});
	});
});
