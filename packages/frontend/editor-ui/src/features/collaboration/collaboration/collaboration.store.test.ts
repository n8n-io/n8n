import { setActivePinia, createPinia } from 'pinia';
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { nextTick, reactive, ref } from 'vue';
import { ResponseError } from '@n8n/rest-api-client';
import { useCollaborationStore } from './collaboration.store';

const mockFetchWorkflow = vi.fn();
const mockShowMessage = vi.fn();
const mockGetWorkflowWriteLock = vi.fn();
const mockUiStore = reactive({ stateIsDirty: false });

const mockPushStore = {
	send: vi.fn(),
	addEventListener: vi.fn().mockReturnValue(vi.fn()),
	clearQueue: vi.fn(),
};

const mockWorkflowId = ref('workflow-1');
const mockIsWorkflowSaved = ref<Record<string, boolean>>({
	'workflow-1': true,
	'workflow-2': true,
});

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => mockPushStore,
}));

vi.mock('@/app/stores/workflows.store', () => ({
	useWorkflowsStore: () => ({
		get workflowId() {
			return mockWorkflowId.value;
		},
		get isWorkflowSaved() {
			return mockIsWorkflowSaved.value;
		},
	}),
}));

vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => ({
		fetchWorkflow: mockFetchWorkflow,
	}),
}));

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => ({
		currentUserId: 'user-1',
	}),
}));

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => mockUiStore,
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: mockShowMessage,
	}),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string) => key,
	}),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({
		restApiContext: {},
		pushRef: 'push-1',
	}),
}));

vi.mock('@/features/ai/assistant/builder.store', () => ({
	useBuilderStore: () => ({
		streaming: false,
	}),
}));

vi.mock('@/app/api/workflows', () => ({
	getWorkflowWriteLock: (...args: unknown[]) => mockGetWorkflowWriteLock(...args),
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({}),
}));

vi.mock('@/app/composables/useBeforeUnload', () => ({
	useBeforeUnload: () => ({
		addBeforeUnloadEventBindings: vi.fn(),
		removeBeforeUnloadEventBindings: vi.fn(),
		addBeforeUnloadHandler: vi.fn(),
	}),
}));

describe('useCollaborationStore', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		mockWorkflowId.value = 'workflow-1';
		mockIsWorkflowSaved.value = { 'workflow-1': true, 'workflow-2': true };
		mockUiStore.stateIsDirty = false;
		mockShowMessage.mockImplementation(() => ({ close: vi.fn() }));
		mockGetWorkflowWriteLock.mockResolvedValue(null);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('workflowId change handling', () => {
		test('should not send release message when collaboratingWorkflowId is null', () => {
			const store = useCollaborationStore();

			// Don't initialize - collaboratingWorkflowId remains null
			store.releaseWriteAccess();

			// Should not have sent the writeAccessReleaseRequested message
			const releaseCall = mockPushStore.send.mock.calls.find(
				(call) => (call[0] as { type: string }).type === 'writeAccessReleaseRequested',
			);
			expect(releaseCall).toBeUndefined();
		});

		test('should use stored collaboratingWorkflowId when notifying workflow closed', async () => {
			const store = useCollaborationStore();

			// Initialize collaboration on workflow-1
			await store.initialize('workflow-1');

			// Clear any calls from initialization
			mockPushStore.send.mockClear();

			// Change workflowId to workflow-2 (simulating navigation)
			mockWorkflowId.value = 'workflow-2';

			// Terminate - should use the stored collaboratingWorkflowId (workflow-1)
			store.terminate();

			expect(mockPushStore.send).toHaveBeenCalledWith({
				type: 'workflowClosed',
				workflowId: 'workflow-1',
			});
		});
	});

	describe('remote workflow updates', () => {
		test('should show one sticky warning toast when remote update is blocked by dirty state and close it when clean again', async () => {
			const close = vi.fn();
			mockShowMessage.mockReturnValue({ close });
			const store = useCollaborationStore();

			await store.initialize('workflow-1');
			const handler = mockPushStore.addEventListener.mock.calls[0][0] as (event: {
				type: string;
				data: { workflowId: string };
			}) => void;
			mockUiStore.stateIsDirty = true;

			handler({
				type: 'workflowUpdated',
				data: { workflowId: 'workflow-1' },
			});
			handler({
				type: 'workflowUpdated',
				data: { workflowId: 'workflow-1' },
			});

			expect(mockShowMessage).toHaveBeenCalledTimes(1);
			expect(mockShowMessage).toHaveBeenCalledWith({
				title: 'workflows.remoteUpdateBlocked.title',
				message: 'workflows.remoteUpdateBlocked.message',
				type: 'warning',
				duration: 0,
				onClose: expect.any(Function),
			});
			expect(mockFetchWorkflow).not.toHaveBeenCalled();

			mockUiStore.stateIsDirty = false;
			await nextTick();

			expect(close).toHaveBeenCalledTimes(1);
		});
	});

	describe('write-lock state polling', () => {
		type PushHandler = (event: {
			type: string;
			data: { workflowId: string; clientId: string; userId: string };
		}) => void;

		const otherWriterLock = { clientId: 'other-client', userId: 'other-user' };

		const initializeAsReader = async () => {
			const store = useCollaborationStore();
			await store.initialize('workflow-1');
			const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
			handler({
				type: 'writeAccessAcquired',
				data: { workflowId: 'workflow-1', ...otherWriterLock },
			});
			return { store, handler };
		};

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		test('should stop polling after a poll fails and clear the stale lock', async () => {
			const { store } = await initializeAsReader();
			expect(store.isAnyoneWriting).toBe(true);

			mockGetWorkflowWriteLock.mockRejectedValue(new Error('network error'));
			mockGetWorkflowWriteLock.mockClear();

			await vi.advanceTimersByTimeAsync(20_000);

			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
			expect(store.isAnyoneWriting).toBe(false);

			await vi.advanceTimersByTimeAsync(60_000);
			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
		});

		test('should not re-arm polling from push events after a poll fails with 401', async () => {
			const { store, handler } = await initializeAsReader();
			expect(store.isAnyoneWriting).toBe(true);

			// Session expires: every write-lock fetch now fails with 401
			mockGetWorkflowWriteLock.mockRejectedValue(
				new ResponseError('Unauthorized', { httpStatusCode: 401 }),
			);
			mockGetWorkflowWriteLock.mockClear();

			await vi.advanceTimersByTimeAsync(20_000);
			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);

			// Push events keep arriving over the still-open websocket, but must
			// not restart polling against the expired session
			for (let i = 0; i < 5; i++) {
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});
				await vi.advanceTimersByTimeAsync(20_000);
			}

			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
		});

		test('should resume polling after re-initialization following a 401', async () => {
			const { store } = await initializeAsReader();

			mockGetWorkflowWriteLock.mockRejectedValue(
				new ResponseError('Unauthorized', { httpStatusCode: 401 }),
			);
			await vi.advanceTimersByTimeAsync(20_000);

			store.terminate();

			// Fresh session: initialize again and become a reader
			mockGetWorkflowWriteLock.mockResolvedValue(otherWriterLock);
			mockPushStore.addEventListener.mockClear();
			await store.initialize('workflow-1');

			mockGetWorkflowWriteLock.mockClear();
			await vi.advanceTimersByTimeAsync(20_000);
			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
		});

		test('should not continue polling after terminate', async () => {
			await initializeAsReader();
			const store = useCollaborationStore();

			store.terminate();
			mockGetWorkflowWriteLock.mockClear();

			await vi.advanceTimersByTimeAsync(60_000);
			expect(mockGetWorkflowWriteLock).not.toHaveBeenCalled();
		});
	});

	describe('ensureWriteLockState', () => {
		test('fetches write-lock state before initialize without leaving stale state behind', async () => {
			mockGetWorkflowWriteLock.mockResolvedValueOnce({
				clientId: 'other-client',
				userId: 'other-user',
			});
			const store = useCollaborationStore();

			const state = await store.ensureWriteLockState('workflow-1');

			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
			expect(state).toEqual({ shouldBeReadOnly: true, isCurrentUserWriter: false });
			// Without an active CollaborationPane/initialize(), shared state stays clean
			// so switching workflows in canvas-only mode cannot inherit a stale lock.
			expect(store.shouldBeReadOnly).toBe(false);
		});

		test('identifies locks held by the same user in another tab vs current tab', async () => {
			const store = useCollaborationStore();

			mockGetWorkflowWriteLock.mockResolvedValueOnce({
				clientId: 'other-tab',
				userId: 'user-1',
			});
			expect(await store.ensureWriteLockState('workflow-1')).toEqual({
				shouldBeReadOnly: true,
				isCurrentUserWriter: true,
			});

			mockGetWorkflowWriteLock.mockResolvedValueOnce({
				clientId: 'push-1',
				userId: 'user-1',
			});
			expect(await store.ensureWriteLockState('workflow-1')).toEqual({
				shouldBeReadOnly: false,
				isCurrentUserWriter: true,
			});
		});

		test('shares an in-flight initialize write-lock fetch and updates store state', async () => {
			const deferred = Promise.withResolvers<{ clientId: string; userId: string } | null>();
			mockGetWorkflowWriteLock.mockReturnValueOnce(deferred.promise);
			const store = useCollaborationStore();

			const initPromise = store.initialize('workflow-1');
			const ensurePromise = store.ensureWriteLockState('workflow-1');

			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);

			deferred.resolve({ clientId: 'other-client', userId: 'other-user' });
			const [state] = await Promise.all([ensurePromise, initPromise]);

			expect(state).toEqual({ shouldBeReadOnly: true, isCurrentUserWriter: false });
			expect(store.shouldBeReadOnly).toBe(true);
		});

		test('reuses live store state without refetching once initialized for the workflow', async () => {
			mockGetWorkflowWriteLock.mockResolvedValueOnce({
				clientId: 'other-client',
				userId: 'other-user',
			});
			const store = useCollaborationStore();

			await store.initialize('workflow-1');
			mockGetWorkflowWriteLock.mockClear();

			const state = await store.ensureWriteLockState('workflow-1');

			expect(mockGetWorkflowWriteLock).not.toHaveBeenCalled();
			expect(state).toEqual({ shouldBeReadOnly: true, isCurrentUserWriter: false });
		});

		test('does not register listeners if terminate runs while initialize fetch is in flight', async () => {
			const deferred = Promise.withResolvers<{ clientId: string; userId: string } | null>();
			mockGetWorkflowWriteLock.mockReturnValueOnce(deferred.promise);
			const store = useCollaborationStore();

			const initPromise = store.initialize('workflow-1');
			store.terminate();
			deferred.resolve({ clientId: 'other-client', userId: 'other-user' });
			await initPromise;

			expect(mockPushStore.addEventListener).not.toHaveBeenCalled();
			expect(store.shouldBeReadOnly).toBe(false);
		});

		test('accepts the response when initialize joins an in-flight ensureWriteLockState fetch for the same workflow', async () => {
			const deferred = Promise.withResolvers<{ clientId: string; userId: string } | null>();
			mockGetWorkflowWriteLock.mockReturnValueOnce(deferred.promise);
			const store = useCollaborationStore();

			const ensurePromise = store.ensureWriteLockState('workflow-1');
			const initPromise = store.initialize('workflow-1');

			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);

			deferred.resolve(null);
			const [state] = await Promise.all([ensurePromise, initPromise]);

			expect(state).toEqual({ shouldBeReadOnly: false, isCurrentUserWriter: false });
			expect(store.shouldBeReadOnly).toBe(false);
		});

		test('ignores a stale lock response from a terminated session after the same workflow is reinitialized', async () => {
			const firstFetch = Promise.withResolvers<{ clientId: string; userId: string } | null>();
			const secondFetch = Promise.withResolvers<{ clientId: string; userId: string } | null>();
			mockGetWorkflowWriteLock
				.mockReturnValueOnce(firstFetch.promise)
				.mockReturnValueOnce(secondFetch.promise);
			const store = useCollaborationStore();

			const firstInit = store.initialize('workflow-1');
			const ensurePromise = store.ensureWriteLockState('workflow-1');

			store.terminate();
			const secondInit = store.initialize('workflow-1');

			firstFetch.resolve({ clientId: 'stale-client', userId: 'stale-user' });
			const state = await ensurePromise;

			expect(state).toEqual({
				shouldBeReadOnly: true,
				isCurrentUserWriter: false,
				lockStateUnavailable: true,
			});
			expect(store.shouldBeReadOnly).toBe(false);

			secondFetch.resolve(null);
			await Promise.all([firstInit, secondInit]);

			expect(store.shouldBeReadOnly).toBe(false);
		});

		test('fails closed when a terminated session resolves with no lock after reinitialization', async () => {
			const firstFetch = Promise.withResolvers<{ clientId: string; userId: string } | null>();
			const secondFetch = Promise.withResolvers<{ clientId: string; userId: string } | null>();
			mockGetWorkflowWriteLock
				.mockReturnValueOnce(firstFetch.promise)
				.mockReturnValueOnce(secondFetch.promise);
			const store = useCollaborationStore();

			const firstInit = store.initialize('workflow-1');
			const ensurePromise = store.ensureWriteLockState('workflow-1');

			store.terminate();
			const secondInit = store.initialize('workflow-1');

			firstFetch.resolve(null);
			const state = await ensurePromise;

			expect(state).toEqual({
				shouldBeReadOnly: true,
				isCurrentUserWriter: false,
				lockStateUnavailable: true,
			});

			secondFetch.resolve({ clientId: 'other-client', userId: 'other-user' });
			await Promise.all([firstInit, secondInit]);

			expect(store.shouldBeReadOnly).toBe(true);
		});

		test('fails closed when fetching the write-lock state fails with a non-401 error', async () => {
			mockGetWorkflowWriteLock.mockRejectedValueOnce(new Error('network error'));
			const store = useCollaborationStore();

			const state = await store.ensureWriteLockState('workflow-1');

			expect(state).toEqual({
				shouldBeReadOnly: true,
				isCurrentUserWriter: false,
				lockStateUnavailable: true,
			});
			expect(store.shouldBeReadOnly).toBe(false);
		});

		test('fails closed when fetching the write-lock state fails with 401', async () => {
			mockGetWorkflowWriteLock.mockRejectedValueOnce(
				new ResponseError('Unauthorized', { httpStatusCode: 401 }),
			);
			const store = useCollaborationStore();

			const state = await store.ensureWriteLockState('workflow-1');

			expect(state).toEqual({
				shouldBeReadOnly: true,
				isCurrentUserWriter: false,
				lockStateUnavailable: true,
			});
		});

		test('retries fetching the write-lock state if initialize failed to fetch it', async () => {
			mockGetWorkflowWriteLock
				.mockRejectedValueOnce(new Error('transient error'))
				.mockResolvedValueOnce({ clientId: 'other-client', userId: 'other-user' });
			const store = useCollaborationStore();

			await store.initialize('workflow-1');
			const state = await store.ensureWriteLockState('workflow-1');

			expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(2);
			expect(state).toEqual({ shouldBeReadOnly: true, isCurrentUserWriter: false });
			expect(store.shouldBeReadOnly).toBe(true);
		});

		test('returns editable state for an unsaved workflow without calling the API', async () => {
			mockIsWorkflowSaved.value = { 'workflow-1': false };
			const store = useCollaborationStore();

			const state = await store.ensureWriteLockState('workflow-1');

			expect(mockGetWorkflowWriteLock).not.toHaveBeenCalled();
			expect(state).toEqual({ shouldBeReadOnly: false, isCurrentUserWriter: false });
		});

		describe('poll failures and timer recovery', () => {
			type PushHandler = (event: {
				type: string;
				data: { workflowId: string; clientId: string; userId: string };
			}) => void;

			const otherWriterLock = { clientId: 'other-client', userId: 'other-user' };

			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			test('re-verifies and fails closed after a periodic lock poll fails with a network error', async () => {
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});
				expect(store.shouldBeReadOnly).toBe(true);

				mockGetWorkflowWriteLock.mockRejectedValue(new Error('network error'));
				mockGetWorkflowWriteLock.mockClear();

				await vi.advanceTimersByTimeAsync(20_000);
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
				expect(store.shouldBeReadOnly).toBe(false);

				const state = await store.ensureWriteLockState('workflow-1');
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(2);
				expect(state).toEqual({
					shouldBeReadOnly: true,
					isCurrentUserWriter: false,
					lockStateUnavailable: true,
				});
			});

			test('re-verifies and fails closed after a periodic lock poll fails with 401', async () => {
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				mockGetWorkflowWriteLock.mockRejectedValue(
					new ResponseError('Unauthorized', { httpStatusCode: 401 }),
				);
				mockGetWorkflowWriteLock.mockClear();

				await vi.advanceTimersByTimeAsync(20_000);
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
				expect(store.shouldBeReadOnly).toBe(false);

				const state = await store.ensureWriteLockState('workflow-1');
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(2);
				expect(state).toEqual({
					shouldBeReadOnly: true,
					isCurrentUserWriter: false,
					lockStateUnavailable: true,
				});
			});

			test('starts lock-state polling when ensureWriteLockState recovers another client lock after a failed initialize fetch', async () => {
				mockGetWorkflowWriteLock
					.mockRejectedValueOnce(new Error('transient error'))
					.mockResolvedValueOnce(otherWriterLock)
					.mockResolvedValueOnce(null);
				const store = useCollaborationStore();

				await store.initialize('workflow-1');
				const state = await store.ensureWriteLockState('workflow-1');

				expect(state).toEqual({ shouldBeReadOnly: true, isCurrentUserWriter: false });
				expect(store.shouldBeReadOnly).toBe(true);

				// Polling should now run and clear the lock once it expires on the backend.
				await vi.advanceTimersByTimeAsync(20_000);
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(3);
				expect(store.shouldBeReadOnly).toBe(false);

				await vi.advanceTimersByTimeAsync(40_000);
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(3);
			});

			test('starts write-lock heartbeat when ensureWriteLockState recovers the current tab lock after a failed initialize fetch', async () => {
				mockGetWorkflowWriteLock
					.mockRejectedValueOnce(new Error('transient error'))
					.mockResolvedValueOnce({ clientId: 'push-1', userId: 'user-1' });
				const store = useCollaborationStore();

				await store.initialize('workflow-1');
				mockPushStore.send.mockClear();

				const state = await store.ensureWriteLockState('workflow-1');

				expect(state).toEqual({ shouldBeReadOnly: false, isCurrentUserWriter: true });
				expect(store.isCurrentTabWriter).toBe(true);

				// Keep the tab active past the 20s inactivity threshold so the 30s heartbeat fires.
				await vi.advanceTimersByTimeAsync(15_000);
				store.recordActivity();
				await vi.advanceTimersByTimeAsync(15_000);

				expect(mockPushStore.send).toHaveBeenCalledWith({
					type: 'writeAccessHeartbeat',
					workflowId: 'workflow-1',
				});
			});

			test('ignores a stale lock poll response after terminate and re-initialization', async () => {
				const stalePoll = Promise.withResolvers<{ clientId: string; userId: string } | null>();
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				mockGetWorkflowWriteLock.mockReturnValueOnce(stalePoll.promise);
				await vi.advanceTimersByTimeAsync(20_000);

				store.terminate();
				mockGetWorkflowWriteLock.mockResolvedValueOnce(otherWriterLock);
				await store.initialize('workflow-1');
				expect(store.shouldBeReadOnly).toBe(true);

				stalePoll.resolve(null);
				await Promise.resolve();

				expect(store.shouldBeReadOnly).toBe(true);
			});

			test('ignores a stale lock poll resolving null after another client acquires the lock mid-poll', async () => {
				const stalePoll = Promise.withResolvers<{ clientId: string; userId: string } | null>();
				const newWriterLock = { clientId: 'third-client', userId: 'third-user' };
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				mockGetWorkflowWriteLock.mockClear();
				mockGetWorkflowWriteLock.mockReturnValueOnce(stalePoll.promise);
				await vi.advanceTimersByTimeAsync(20_000);
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);

				// Another client acquires the lock via push event while the poll is in flight.
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...newWriterLock },
				});

				stalePoll.resolve(null);
				await Promise.resolve();

				expect(store.shouldBeReadOnly).toBe(true);
				expect(await store.ensureWriteLockState('workflow-1')).toEqual({
					shouldBeReadOnly: true,
					isCurrentUserWriter: false,
				});
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);

				// Polling for the new lock should still be active.
				mockGetWorkflowWriteLock.mockResolvedValueOnce(null);
				await vi.advanceTimersByTimeAsync(20_000);
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(2);
				expect(store.shouldBeReadOnly).toBe(false);
			});

			test('ignores a stale failed lock poll after the current tab acquires the lock mid-poll', async () => {
				const stalePoll = Promise.withResolvers<{ clientId: string; userId: string } | null>();
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				mockGetWorkflowWriteLock.mockClear();
				mockGetWorkflowWriteLock.mockReturnValueOnce(stalePoll.promise);
				await vi.advanceTimersByTimeAsync(20_000);

				// Current tab acquires the lock while the poll is in flight.
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', clientId: 'push-1', userId: 'user-1' },
				});

				stalePoll.reject(new Error('network error'));
				await Promise.resolve();
				await Promise.resolve();

				expect(store.isCurrentTabWriter).toBe(true);
				expect(store.shouldBeReadOnly).toBe(false);
				expect(await store.ensureWriteLockState('workflow-1')).toEqual({
					shouldBeReadOnly: false,
					isCurrentUserWriter: true,
				});
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
			});

			test('ignores a stale failed lock poll after writeAccessReleased arrives mid-poll', async () => {
				const stalePoll = Promise.withResolvers<{ clientId: string; userId: string } | null>();
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				mockGetWorkflowWriteLock.mockClear();
				mockGetWorkflowWriteLock.mockReturnValueOnce(stalePoll.promise);
				await vi.advanceTimersByTimeAsync(20_000);

				handler({
					type: 'writeAccessReleased',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				stalePoll.reject(new Error('network error'));
				await Promise.resolve();
				await Promise.resolve();

				// Live push event confirmed the lock was released, so ensureWriteLockState keeps the fast path.
				expect(await store.ensureWriteLockState('workflow-1')).toEqual({
					shouldBeReadOnly: false,
					isCurrentUserWriter: false,
				});
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
			});

			test('ignores a stale failed lock poll after the lock holder leaves collaborators mid-poll', async () => {
				const stalePoll = Promise.withResolvers<{ clientId: string; userId: string } | null>();
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as (event: {
					type: string;
					data: Record<string, unknown>;
				}) => void;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				mockGetWorkflowWriteLock.mockClear();
				mockGetWorkflowWriteLock.mockReturnValueOnce(stalePoll.promise);
				await vi.advanceTimersByTimeAsync(20_000);

				handler({
					type: 'collaboratorsChanged',
					data: { workflowId: 'workflow-1', collaborators: [] },
				});
				expect(store.shouldBeReadOnly).toBe(false);

				stalePoll.reject(new Error('network error'));
				await Promise.resolve();
				await Promise.resolve();

				expect(await store.ensureWriteLockState('workflow-1')).toEqual({
					shouldBeReadOnly: false,
					isCurrentUserWriter: false,
				});
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
			});

			test('unsuspends lock-state polling when ensureWriteLockState succeeds with no active lock after a 401', async () => {
				const store = useCollaborationStore();
				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				// 401 suspends polling and clears known lock state.
				mockGetWorkflowWriteLock.mockRejectedValueOnce(
					new ResponseError('Unauthorized', { httpStatusCode: 401 }),
				);
				mockGetWorkflowWriteLock.mockClear();
				await vi.advanceTimersByTimeAsync(20_000);
				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);

				// Auth recovers while nobody holds the lock.
				mockGetWorkflowWriteLock.mockResolvedValueOnce(null);
				expect(await store.ensureWriteLockState('workflow-1')).toEqual({
					shouldBeReadOnly: false,
					isCurrentUserWriter: false,
				});

				// When another user later acquires the lock, polling must resume.
				handler({
					type: 'writeAccessAcquired',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});
				expect(store.shouldBeReadOnly).toBe(true);

				mockGetWorkflowWriteLock.mockClear();
				mockGetWorkflowWriteLock.mockResolvedValueOnce(null);
				await vi.advanceTimersByTimeAsync(20_000);

				expect(mockGetWorkflowWriteLock).toHaveBeenCalledTimes(1);
				expect(store.shouldBeReadOnly).toBe(false);
			});

			test('refreshes lastActivityTime when ensureWriteLockState recovers the current tab lock after inactivity', async () => {
				mockGetWorkflowWriteLock
					.mockRejectedValueOnce(new Error('transient error'))
					.mockResolvedValueOnce({ clientId: 'push-1', userId: 'user-1' });
				const store = useCollaborationStore();

				await store.initialize('workflow-1');
				// Wait past the 20s inactivity threshold before recovering the lock.
				await vi.advanceTimersByTimeAsync(25_000);
				mockPushStore.send.mockClear();

				const state = await store.ensureWriteLockState('workflow-1');
				expect(state).toEqual({ shouldBeReadOnly: false, isCurrentUserWriter: true });
				expect(store.isCurrentTabWriter).toBe(true);

				// The next 5s inactivity check must not immediately drop the recovered lock.
				await vi.advanceTimersByTimeAsync(5_000);
				expect(store.isCurrentTabWriter).toBe(true);
				expect(mockPushStore.send).not.toHaveBeenCalledWith(
					expect.objectContaining({ type: 'writeAccessReleaseRequested' }),
				);

				// After a full 20s of inactivity from recovery, the lock is released normally.
				await vi.advanceTimersByTimeAsync(15_000);
				expect(store.isCurrentTabWriter).toBe(false);
				expect(mockPushStore.send).toHaveBeenCalledWith({
					type: 'writeAccessReleaseRequested',
					workflowId: 'workflow-1',
				});
			});

			test('prefers live state when writeAccessReleased arrives while ensureWriteLockState is in flight', async () => {
				const fetchDeferred = Promise.withResolvers<{ clientId: string; userId: string } | null>();
				mockGetWorkflowWriteLock
					.mockRejectedValueOnce(new Error('transient error'))
					.mockReturnValueOnce(fetchDeferred.promise);
				const store = useCollaborationStore();

				await store.initialize('workflow-1');
				const handler = mockPushStore.addEventListener.mock.calls[0][0] as PushHandler;

				const ensurePromise = store.ensureWriteLockState('workflow-1');
				handler({
					type: 'writeAccessReleased',
					data: { workflowId: 'workflow-1', ...otherWriterLock },
				});

				// Stale HTTP response still reports the lock that was just released.
				fetchDeferred.resolve(otherWriterLock);
				const state = await ensurePromise;

				expect(state).toEqual({ shouldBeReadOnly: false, isCurrentUserWriter: false });
				expect(store.shouldBeReadOnly).toBe(false);
			});
		});
	});
});
