/* eslint-disable import-x/extensions */
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { Collaborator } from '@n8n/api-types';
import type { IWorkflowDb } from '@/Interface';

import { TIME } from '@/app/constants';
import { useI18n } from '@n8n/i18n';
import { STORES } from '@n8n/stores';
import { useBeforeUnload } from '@/app/composables/useBeforeUnload';
import { useToast } from '@n8n/composables/useToast';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUIStore } from '@/app/stores/ui.store';
import { useBuilderStore } from '@/features/ai/assistant/builder.store';
import { useUsersStore } from '@n8n/stores/users.store';
import * as workflowsApi from '@/app/api/workflows';
import { ResponseError } from '@n8n/rest-api-client';

const HEARTBEAT_INTERVAL = 5 * TIME.MINUTE;
const WRITE_LOCK_HEARTBEAT_INTERVAL = 30 * TIME.SECOND;
const LOCK_STATE_POLL_INTERVAL = 20 * TIME.SECOND;
const INACTIVITY_CHECK_INTERVAL = 5 * TIME.SECOND;
const INACTIVITY_TIMEOUT_THRESHOLD = 20 * TIME.SECOND;

type WriteLock = { clientId: string; userId: string };

export type WriteLockState = {
	shouldBeReadOnly: boolean;
	isCurrentUserWriter: boolean;
	lockStateUnavailable?: boolean;
};

/**
 * Store for tracking active users for workflows. I.e. to show
 * who is collaboratively viewing/editing the workflow at the same time.
 */
export const useCollaborationStore = defineStore(STORES.COLLABORATION, () => {
	const pushStore = usePushConnectionStore();
	const workflowsStore = useWorkflowsStore();
	const workflowsListStore = useWorkflowsListStore();
	const usersStore = useUsersStore();
	const uiStore = useUIStore();
	const rootStore = useRootStore();
	const builderStore = useBuilderStore();
	const toast = useToast();
	const i18n = useI18n();

	const route = useRoute();
	const { addBeforeUnloadEventBindings, removeBeforeUnloadEventBindings, addBeforeUnloadHandler } =
		useBeforeUnload({ route });
	const unloadTimeout = ref<NodeJS.Timeout | null>(null);

	const collaborators = ref<Collaborator[]>([]);

	// Write-lock state for single-write mode
	const currentWriterLock = ref<WriteLock | null>(null);
	const lastActivityTime = ref<number>(Date.now());
	const activityCheckInterval = ref<number | null>(null);

	const heartbeatTimer = ref<number | null>(null);
	const writeLockHeartbeatTimer = ref<number | null>(null);
	const lockStatePollTimer = ref<number | null>(null);

	// Once a write-lock fetch fails with a 401, every future poll from this tab
	// will fail the same way, while push events (delivered over the still-open
	// websocket) keep re-arming the poller. Suspend polling until the store is
	// re-initialized to avoid a sustained stream of failing requests.
	let lockStatePollingSuspended = false;
	let initializeGeneration = 0;
	let writeLockEventVersion = 0;
	let hasKnownWriteLockState = false;
	let writeLockFetchId = 0;
	let writeLockFetchPromise: Promise<WriteLock | null | undefined> | null = null;
	let writeLockFetchWorkflowId: string | null = null;
	let activeWriteLockFetchId: number | null = null;
	let initializeFetchId: number | null = null;

	const pushStoreEventListenerRemovalFn = ref<(() => void) | null>(null);

	// Track the workflowId we're currently collaborating on
	// This is needed because workflowsStore.workflowId may change before terminate() is called
	const collaboratingWorkflowId = ref<string | null>(null);

	// Callback for refreshing the canvas after workflow updates
	let refreshCanvasCallback: ((workflow: IWorkflowDb) => void) | null = null;
	let pendingRemoteUpdateNotification: { close: () => void } | null = null;

	// Computed properties for write-lock state
	const isCurrentTabWriter = computed(() => {
		return currentWriterLock.value?.clientId === rootStore.pushRef;
	});

	const isCurrentUserWriter = computed(() => {
		return currentWriterLock.value?.userId === usersStore.currentUserId;
	});

	const currentWriter = computed(() => {
		return collaborators.value.find((c) => c.user.id === currentWriterLock.value?.userId) ?? null;
	});

	const isAnyoneWriting = computed(() => {
		return currentWriterLock.value !== null;
	});

	const shouldBeReadOnly = computed(() => {
		return isAnyoneWriting.value && !isCurrentTabWriter.value;
	});

	async function fetchWriteLockState(workflowId: string): Promise<WriteLock | null | undefined> {
		try {
			if (!workflowsStore.isWorkflowSaved[workflowId]) {
				return null;
			}

			const response = await workflowsApi.getWorkflowWriteLock(
				rootStore.restApiContext,
				workflowId,
			);
			return response ?? null;
		} catch (error) {
			if (error instanceof ResponseError && error.httpStatusCode === 401) {
				lockStatePollingSuspended = true;
				stopLockStatePolling();
			}
			return undefined;
		}
	}

	function getOrStartWriteLockFetch(workflowId: string): {
		fetchId: number;
		promise: Promise<WriteLock | null | undefined>;
	} {
		if (
			writeLockFetchPromise &&
			writeLockFetchWorkflowId === workflowId &&
			activeWriteLockFetchId !== null
		) {
			return { fetchId: activeWriteLockFetchId, promise: writeLockFetchPromise };
		}

		const fetchId = ++writeLockFetchId;
		const promise = fetchWriteLockState(workflowId);
		writeLockFetchWorkflowId = workflowId;
		writeLockFetchPromise = promise;
		activeWriteLockFetchId = fetchId;

		void promise.finally(() => {
			if (writeLockFetchPromise === promise) {
				writeLockFetchPromise = null;
				writeLockFetchWorkflowId = null;
				activeWriteLockFetchId = null;
			}
		});

		return { fetchId, promise };
	}

	/**
	 * Ensures the collaboration write-lock state for `workflowId` is loaded before
	 * edit-guarded flows (such as cold-loading `/debug/:executionId`) proceed.
	 * Reuses an active or in-flight `initialize(workflowId)` fetch when available,
	 * and fails closed if the fetch fails or the session changes while awaiting.
	 */
	async function ensureWriteLockState(workflowId: string): Promise<WriteLockState> {
		if (!workflowId) {
			return { shouldBeReadOnly: false, isCurrentUserWriter: false };
		}

		if (
			pushStoreEventListenerRemovalFn.value &&
			collaboratingWorkflowId.value === workflowId &&
			hasKnownWriteLockState
		) {
			return {
				shouldBeReadOnly: shouldBeReadOnly.value,
				isCurrentUserWriter: isCurrentUserWriter.value,
			};
		}

		const generation = initializeGeneration;
		const lockEventVersion = writeLockEventVersion;
		const { fetchId, promise } = getOrStartWriteLockFetch(workflowId);
		const writeLock = await promise;

		// Accept the response only if the collaboration session has not changed,
		// or if initialize(workflowId) joined this exact in-flight fetch.
		const isSameSession =
			initializeGeneration === generation ||
			(collaboratingWorkflowId.value === workflowId && initializeFetchId === fetchId);

		if (!isSameSession) {
			return {
				shouldBeReadOnly: true,
				isCurrentUserWriter: false,
				lockStateUnavailable: true,
			};
		}

		// Populate shared state only when collaboration is active/initializing for this workflow.
		// In canvas-only mode (no CollaborationPane to call terminate()), return the snapshot
		// without leaving a stale lock behind across workflow switches.
		if (collaboratingWorkflowId.value === workflowId) {
			if (writeLock !== undefined) {
				lockStatePollingSuspended = false;
			}
			// Prefer live state if a push event updated the lock while the fetch was in flight.
			if (writeLockEventVersion !== lockEventVersion && hasKnownWriteLockState) {
				if (
					writeLock !== undefined &&
					shouldBeReadOnly.value &&
					lockStatePollTimer.value === null
				) {
					startLockStatePolling(workflowId);
				}
				return {
					shouldBeReadOnly: shouldBeReadOnly.value,
					isCurrentUserWriter: isCurrentUserWriter.value,
				};
			}
			if (writeLock !== undefined) {
				hasKnownWriteLockState = true;
			}
			if (writeLock && !currentWriterLock.value) {
				currentWriterLock.value = writeLock;
				syncWriteLockTimers(workflowId);
			}
			if (currentWriterLock.value) {
				return {
					shouldBeReadOnly: shouldBeReadOnly.value,
					isCurrentUserWriter: isCurrentUserWriter.value,
				};
			}
		}

		if (writeLock === undefined) {
			return {
				shouldBeReadOnly: true,
				isCurrentUserWriter: false,
				lockStateUnavailable: true,
			};
		}

		if (writeLock === null) {
			return { shouldBeReadOnly: false, isCurrentUserWriter: false };
		}

		return {
			shouldBeReadOnly: writeLock.clientId !== rootStore.pushRef,
			isCurrentUserWriter: writeLock.userId === usersStore.currentUserId,
		};
	}

	function notifyWorkflowOpened() {
		if (!collaboratingWorkflowId.value) return;
		pushStore.send({ type: 'workflowOpened', workflowId: collaboratingWorkflowId.value });
	}

	function notifyWorkflowClosed() {
		if (!collaboratingWorkflowId.value) return;
		pushStore.send({ type: 'workflowClosed', workflowId: collaboratingWorkflowId.value });

		collaborators.value = collaborators.value.filter(
			({ user }) => user.id !== usersStore.currentUserId,
		);
	}

	const stopHeartbeat = () => {
		if (heartbeatTimer.value !== null) {
			clearInterval(heartbeatTimer.value);
			heartbeatTimer.value = null;
		}
	};

	const startHeartbeat = () => {
		stopHeartbeat();
		heartbeatTimer.value = window.setInterval(notifyWorkflowOpened, HEARTBEAT_INTERVAL);
	};

	const stopWriteLockHeartbeat = () => {
		if (writeLockHeartbeatTimer.value !== null) {
			clearInterval(writeLockHeartbeatTimer.value);
			writeLockHeartbeatTimer.value = null;
		}
	};

	const sendWriteLockHeartbeat = () => {
		if (!isCurrentTabWriter.value || !collaboratingWorkflowId.value) {
			stopWriteLockHeartbeat();
			return;
		}

		pushStore.send({
			type: 'writeAccessHeartbeat',
			workflowId: collaboratingWorkflowId.value,
		});
	};

	const startWriteLockHeartbeat = () => {
		stopWriteLockHeartbeat();
		writeLockHeartbeatTimer.value = window.setInterval(
			sendWriteLockHeartbeat,
			WRITE_LOCK_HEARTBEAT_INTERVAL,
		);
	};

	const stopLockStatePolling = () => {
		if (lockStatePollTimer.value !== null) {
			clearInterval(lockStatePollTimer.value);
			lockStatePollTimer.value = null;
		}
	};

	/**
	 * Poll lock state from backend to detect if lock has expired.
	 * Only runs when in read-only mode (someone else has the lock).
	 */
	const pollLockState = async (workflowId: string) => {
		if (!shouldBeReadOnly.value) {
			stopLockStatePolling();
			return;
		}

		const generation = initializeGeneration;
		const lockEventVersion = writeLockEventVersion;
		const writeLock = await fetchWriteLockState(workflowId);
		if (
			initializeGeneration !== generation ||
			collaboratingWorkflowId.value !== workflowId ||
			writeLockEventVersion !== lockEventVersion
		) {
			return;
		}

		if (writeLock === undefined) {
			// Mark lock state unknown so edit guards re-verify and fail closed instead of
			// trusting the cleared lock after a failed poll.
			hasKnownWriteLockState = false;
		}

		// If lock is gone on backend (or poll failed) but still exists in frontend, clear it
		if (!writeLock && currentWriterLock.value) {
			currentWriterLock.value = null;
			stopLockStatePolling();
		}
	};

	const startLockStatePolling = (workflowId: string) => {
		if (lockStatePollingSuspended) {
			return;
		}
		stopLockStatePolling();
		lockStatePollTimer.value = window.setInterval(
			async () => await pollLockState(workflowId),
			LOCK_STATE_POLL_INTERVAL,
		);
	};

	function syncWriteLockTimers(workflowId: string) {
		if (isCurrentTabWriter.value) {
			recordActivity();
			startWriteLockHeartbeat();
			stopLockStatePolling();
		} else {
			stopWriteLockHeartbeat();
			startLockStatePolling(workflowId);
		}
	}

	addBeforeUnloadHandler(() => {
		// Notify that workflow is closed straight away
		notifyWorkflowClosed();
		if (uiStore.stateIsDirty) {
			// If user decided to stay on the page we notify that the workflow is opened again
			unloadTimeout.value = setTimeout(() => notifyWorkflowOpened, 5 * TIME.SECOND);
		}
	});

	function recordActivity() {
		lastActivityTime.value = Date.now();
	}

	function requestWriteAccess() {
		if (isCurrentTabWriter.value) {
			return true;
		}

		if (!collaboratingWorkflowId.value) {
			return false;
		}

		try {
			pushStore.send({
				type: 'writeAccessRequested',
				workflowId: collaboratingWorkflowId.value,
			});
		} catch {
			return false;
		}

		return true;
	}

	function requestWriteAccessForce() {
		if (!collaboratingWorkflowId.value) {
			return false;
		}

		try {
			pushStore.send({
				type: 'writeAccessRequested',
				workflowId: collaboratingWorkflowId.value,
				force: true,
			});
		} catch {
			return false;
		}

		return true;
	}

	function releaseWriteAccess() {
		if (currentWriterLock.value !== null) {
			writeLockEventVersion++;
		}
		currentWriterLock.value = null;
		stopWriteLockHeartbeat();

		if (!collaboratingWorkflowId.value) {
			return true;
		}

		try {
			pushStore.send({
				type: 'writeAccessReleaseRequested',
				workflowId: collaboratingWorkflowId.value,
			});
			return true;
		} catch {
			return false;
		}
	}

	function checkInactivity() {
		if (!isCurrentTabWriter.value) return;

		// Don't release write lock while AI Builder is streaming
		if (builderStore.streaming) {
			return;
		}

		const timeSinceActivity = Date.now() - lastActivityTime.value;

		if (timeSinceActivity >= INACTIVITY_TIMEOUT_THRESHOLD) {
			releaseWriteAccess();
		}
	}

	function stopInactivityCheck() {
		if (activityCheckInterval.value !== null) {
			clearInterval(activityCheckInterval.value);
			activityCheckInterval.value = null;
		}
	}

	function startInactivityCheck() {
		stopInactivityCheck();
		activityCheckInterval.value = window.setInterval(checkInactivity, INACTIVITY_CHECK_INTERVAL);
	}

	function setRefreshCanvasCallback(fn: (workflow: IWorkflowDb) => void) {
		refreshCanvasCallback = fn;
	}

	function closePendingRemoteUpdateNotification() {
		pendingRemoteUpdateNotification?.close();
		pendingRemoteUpdateNotification = null;
	}

	function showPendingRemoteUpdateNotification() {
		if (pendingRemoteUpdateNotification) {
			return;
		}

		pendingRemoteUpdateNotification = toast.showMessage({
			title: i18n.baseText('workflows.remoteUpdateBlocked.title'),
			message: i18n.baseText('workflows.remoteUpdateBlocked.message'),
			type: 'warning',
			duration: 0,
			onClose: () => {
				pendingRemoteUpdateNotification = null;
			},
		});
	}

	async function handleWorkflowUpdate() {
		if (isCurrentTabWriter.value || !collaboratingWorkflowId.value) {
			return;
		}

		// Preserve local unsaved edits until the user explicitly resolves them
		// (This state is possible when autosave is disabled)
		if (uiStore.stateIsDirty) {
			showPendingRemoteUpdateNotification();
			return true;
		}

		try {
			// Fetch the latest workflow data
			const updatedWorkflow = await workflowsListStore.fetchWorkflow(collaboratingWorkflowId.value);

			// Refresh the canvas with the new workflow data
			if (refreshCanvasCallback) {
				refreshCanvasCallback(updatedWorkflow);
			}
			return true;
		} catch (error) {
			console.error('[Collaboration] Error in handleWorkflowUpdate:', error);
			return false;
		}
	}

	watch(
		() => uiStore.stateIsDirty,
		(isDirty) => {
			if (!isDirty) {
				closePendingRemoteUpdateNotification();
			}
		},
		{ flush: 'sync' },
	);

	function handleWriteLockHolderLeft() {
		if (!currentWriterLock.value) return;

		const writerStillPresent = collaborators.value.some(
			(c) => c.user.id === currentWriterLock.value?.userId,
		);

		if (!writerStillPresent) {
			writeLockEventVersion++;
			currentWriterLock.value = null;
		}
	}

	async function initialize(workflowId: string) {
		if (pushStoreEventListenerRemovalFn.value || collaboratingWorkflowId.value === workflowId) {
			return;
		}

		const generation = ++initializeGeneration;

		// Store the workflowId we're collaborating on
		collaboratingWorkflowId.value = workflowId;
		lockStatePollingSuspended = false;
		hasKnownWriteLockState = false;

		// Fetch current write-lock state from backend to restore state after page refresh
		const { fetchId, promise } = getOrStartWriteLockFetch(workflowId);
		initializeFetchId = fetchId;
		const writeLock = await promise;
		if (initializeGeneration !== generation || collaboratingWorkflowId.value !== workflowId) {
			return;
		}

		if (writeLock !== undefined) {
			hasKnownWriteLockState = true;
		}

		if (writeLock) {
			currentWriterLock.value = writeLock;
			syncWriteLockTimers(workflowId);
		}

		pushStoreEventListenerRemovalFn.value = pushStore.addEventListener((event) => {
			if (
				event.type === 'collaboratorsChanged' &&
				event.data.workflowId === collaboratingWorkflowId.value
			) {
				collaborators.value = event.data.collaborators;
				handleWriteLockHolderLeft();
				return;
			}

			if (
				event.type === 'writeAccessAcquired' &&
				event.data.workflowId === collaboratingWorkflowId.value
			) {
				writeLockEventVersion++;
				hasKnownWriteLockState = true;
				currentWriterLock.value = {
					clientId: event.data.clientId,
					userId: event.data.userId,
				};

				syncWriteLockTimers(workflowId);
				return;
			}

			if (
				event.type === 'writeAccessReleased' &&
				event.data.workflowId === collaboratingWorkflowId.value
			) {
				writeLockEventVersion++;
				hasKnownWriteLockState = true;
				currentWriterLock.value = null;
				stopWriteLockHeartbeat();
				stopLockStatePolling();
				return;
			}

			if (
				event.type === 'workflowUpdated' &&
				event.data.workflowId === collaboratingWorkflowId.value
			) {
				void handleWorkflowUpdate();
				return;
			}
		});

		addBeforeUnloadEventBindings();
		notifyWorkflowOpened();
		startHeartbeat();
		startInactivityCheck();
	}

	function terminate() {
		initializeGeneration++;
		writeLockEventVersion++;
		initializeFetchId = null;
		writeLockFetchPromise = null;
		writeLockFetchWorkflowId = null;
		activeWriteLockFetchId = null;
		hasKnownWriteLockState = false;

		if (typeof pushStoreEventListenerRemovalFn.value === 'function') {
			pushStoreEventListenerRemovalFn.value();
			pushStoreEventListenerRemovalFn.value = null;
		}
		notifyWorkflowClosed();
		stopHeartbeat();
		stopWriteLockHeartbeat();
		stopLockStatePolling();
		stopInactivityCheck();
		if (isCurrentTabWriter.value) {
			releaseWriteAccess();
		}
		pushStore.clearQueue();
		removeBeforeUnloadEventBindings();
		if (unloadTimeout.value) {
			clearTimeout(unloadTimeout.value);
		}
		closePendingRemoteUpdateNotification();
		collaboratingWorkflowId.value = null;
		currentWriterLock.value = null;
		collaborators.value = [];
		lockStatePollingSuspended = false;
	}

	return {
		collaborators,
		currentWriter,
		isCurrentTabWriter,
		isCurrentUserWriter,
		isAnyoneWriting,
		shouldBeReadOnly,
		requestWriteAccess,
		requestWriteAccessForce,
		releaseWriteAccess,
		recordActivity,
		ensureWriteLockState,
		initialize,
		terminate,
		startHeartbeat,
		stopHeartbeat,
		setRefreshCanvasCallback,
	};
});
