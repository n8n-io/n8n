import type {
	BuiltObservationLogTaskLockStore,
	ObservationLogTaskKind,
	ObservationLogTaskLockHandle,
} from '../../types/sdk/observation-log';
import { BackgroundTaskTracker } from '../state/background-task-tracker';

const DEFAULT_LOCK_TTL_MS = 30_000;
const DEFAULT_MAX_CAPTURED_ERRORS = 50;

export interface ScopedMemoryTaskDescriptor {
	taskKind: ObservationLogTaskKind;
	observationScopeId: string;
}

export type ScopedMemoryTaskStatus = 'queued' | 'running';

export interface ScopedMemoryTaskInfo extends ScopedMemoryTaskDescriptor {
	id: string;
	status: ScopedMemoryTaskStatus;
	queuedAt: Date;
	startedAt?: Date;
}

export type ScopedMemoryTaskResult<T> =
	| { status: 'completed'; value: T }
	| { status: 'skipped'; reason: 'lock-held' }
	| { status: 'failed'; error: unknown };

export interface ScopedMemoryTaskHandle<T> extends ScopedMemoryTaskDescriptor {
	id: string;
	done: Promise<ScopedMemoryTaskResult<T>>;
}

export interface ScopedMemoryTaskError extends ScopedMemoryTaskDescriptor {
	id: string;
	error: unknown;
	createdAt: Date;
}

type MemoryTaskLifecycleEvent<Info, T> =
	| { type: 'queued'; task: Info }
	| { type: 'started'; task: Info }
	| { type: 'completed'; task: Info; value: T }
	| { type: 'skipped'; task: Info; reason: 'lock-held' }
	| { type: 'failed'; task: Info; error: unknown };

export type ScopedMemoryTaskEvent<T = unknown> = MemoryTaskLifecycleEvent<ScopedMemoryTaskInfo, T>;

/** Observational tasks (observer, reflector) and episodic memory processing. */
export type MemoryTaskKind = ObservationLogTaskKind | 'episodic';

/**
 * A background memory task of any kind. For an episodic task,
 * `observationScopeId` is the episodic write scope (the resource by default).
 */
export interface MemoryTaskInfo extends Omit<ScopedMemoryTaskInfo, 'taskKind'> {
	taskKind: MemoryTaskKind;
}

/** What `Agent.memoryTaskObserver` receives with `includeEpisodic`: observational
 *  and episodic task events. Without it, the observer gets only the observational ones. */
export type MemoryTaskEvent<T = unknown> = MemoryTaskLifecycleEvent<MemoryTaskInfo, T>;

export interface ScopedMemoryTaskRunnerOptions {
	tracker?: BackgroundTaskTracker;
	lockStore?: BuiltObservationLogTaskLockStore;
	lockTtlMs?: number;
	maxCapturedErrors?: number;
	onEvent?: (event: ScopedMemoryTaskEvent) => void;
}

export class ScopedMemoryTaskRunner {
	private readonly tracker: BackgroundTaskTracker;

	private readonly lockStore: BuiltObservationLogTaskLockStore | undefined;

	private readonly lockTtlMs: number;

	private readonly maxCapturedErrors: number;

	private readonly onEvent: ((event: ScopedMemoryTaskEvent) => void) | undefined;

	private readonly queuesByScope = new Map<string, Promise<unknown>>();

	private readonly inFlightTasks = new Map<string, ScopedMemoryTaskInfo>();

	private readonly capturedErrors: ScopedMemoryTaskError[] = [];

	constructor(options: ScopedMemoryTaskRunnerOptions = {}) {
		this.tracker = options.tracker ?? new BackgroundTaskTracker();
		this.lockStore = options.lockStore;
		this.lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
		const maxCapturedErrors = Math.floor(options.maxCapturedErrors ?? DEFAULT_MAX_CAPTURED_ERRORS);
		this.maxCapturedErrors = Number.isFinite(maxCapturedErrors)
			? Math.max(0, maxCapturedErrors)
			: 0;
		this.onEvent = options.onEvent;
	}

	get pendingCount(): number {
		return this.inFlightTasks.size;
	}

	getInFlightTasks(): ScopedMemoryTaskInfo[] {
		return Array.from(this.inFlightTasks.values()).map((task) => ({
			...task,
			queuedAt: new Date(task.queuedAt),
			...(task.startedAt ? { startedAt: new Date(task.startedAt) } : {}),
		}));
	}

	getCapturedErrors(): ScopedMemoryTaskError[] {
		return this.capturedErrors.map((entry) => ({
			...entry,
			createdAt: new Date(entry.createdAt),
		}));
	}

	async flush(): Promise<void> {
		await this.tracker.flush();
	}

	schedule<T>(
		descriptor: ScopedMemoryTaskDescriptor,
		task: () => Promise<T>,
	): ScopedMemoryTaskHandle<T> {
		const id = crypto.randomUUID();
		const info: ScopedMemoryTaskInfo = {
			...descriptor,
			id,
			status: 'queued',
			queuedAt: new Date(),
		};
		this.inFlightTasks.set(id, info);
		this.emit({ type: 'queued', task: this.cloneTaskInfo(info) });

		const scopeKey = descriptor.observationScopeId;
		const previous = this.queuesByScope.get(scopeKey) ?? Promise.resolve();
		const done = previous.catch(() => undefined).then(async () => await this.runTask(info, task));
		const queued = done.finally(() => {
			if (this.queuesByScope.get(scopeKey) === queued) {
				this.queuesByScope.delete(scopeKey);
			}
		});
		this.queuesByScope.set(scopeKey, queued);
		this.tracker.track(queued);

		return { ...descriptor, id, done };
	}

	private async runTask<T>(
		info: ScopedMemoryTaskInfo,
		task: () => Promise<T>,
	): Promise<ScopedMemoryTaskResult<T>> {
		info.status = 'running';
		info.startedAt = new Date();
		this.emit({ type: 'started', task: this.cloneTaskInfo(info) });

		let lock: ObservationLogTaskLockHandle | null = null;
		let stopLockRenewal: (() => void) | undefined;
		try {
			lock = await this.acquireLock(info);
			if (this.lockStore && !lock) {
				const result: ScopedMemoryTaskResult<T> = { status: 'skipped', reason: 'lock-held' };
				this.emit({ type: 'skipped', task: this.cloneTaskInfo(info), reason: 'lock-held' });
				return result;
			}

			// A single acquire covers only `lockTtlMs`, but the task ahead (LLM call +
			// usage callback + persistence) can run longer — renew on the same holder
			// so the lease covers the full task instead of expiring under it.
			if (lock) {
				stopLockRenewal = this.startLockRenewal(info);
			}

			const value = await task();
			this.emit({ type: 'completed', task: this.cloneTaskInfo(info), value });
			return { status: 'completed', value };
		} catch (error) {
			this.captureError(info, error);
			this.emit({ type: 'failed', task: this.cloneTaskInfo(info), error });
			return { status: 'failed', error };
		} finally {
			// Stop is synchronous and never waits on an in-flight renewal request:
			// a stalled lock-store call must never hold up task cleanup, the
			// original lock release, or the next queued task for this scope. If a
			// stalled renewal later resolves anyway, `startLockRenewal` releases
			// its handle itself instead of leaving it held past this point.
			stopLockRenewal?.();
			if (lock) await this.releaseLock(info, lock);
			this.inFlightTasks.delete(info.id);
		}
	}

	/**
	 * Keep an acquired lock alive on the same holder for as long as the task
	 * runs, by reacquiring it at half the TTL. Uses a self-rescheduling
	 * `setTimeout` (not `setInterval`) so renewals never overlap. Returns a
	 * synchronous stop function that only cancels the next scheduled renewal —
	 * it never awaits one already in flight, so a stalled lock-store request
	 * can't block task cleanup. If a renewal that started before stop later
	 * resolves with a handle, `renew` releases it immediately instead of
	 * leaving a lock behind for a holder that has already finished.
	 */
	private startLockRenewal(info: ScopedMemoryTaskInfo): () => void {
		let stopped = false;
		let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
		const intervalMs = Math.max(1, Math.floor(this.lockTtlMs / 2));

		const renew = async (): Promise<void> => {
			try {
				const renewed = await this.acquireLock(info);
				if (stopped) {
					if (renewed) void this.releaseLock(info, renewed);
					return;
				}
				if (!renewed) {
					// Another holder may now own this scope's lock; stop renewing
					// rather than fight over it. The task itself still runs to
					// completion — this only affects lock-based mutual exclusion.
					this.captureError(info, new Error('Observation log task lock renewal lost ownership'));
					stopped = true;
					return;
				}
				scheduleNext();
			} catch (error) {
				this.captureError(info, error);
				if (!stopped) scheduleNext();
			}
		};

		const scheduleNext = (): void => {
			if (stopped) return;
			timeoutHandle = setTimeout(() => {
				void renew();
			}, intervalMs);
		};

		scheduleNext();

		return () => {
			stopped = true;
			if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
		};
	}

	private async acquireLock(
		info: ScopedMemoryTaskInfo,
	): Promise<ObservationLogTaskLockHandle | null> {
		if (!this.lockStore) return null;
		return await this.lockStore.acquireObservationLogTaskLock(
			info.observationScopeId,
			info.taskKind,
			{ holderId: info.id, ttlMs: this.lockTtlMs },
		);
	}

	private async releaseLock(
		info: ScopedMemoryTaskInfo,
		lock: ObservationLogTaskLockHandle,
	): Promise<void> {
		try {
			await this.lockStore?.releaseObservationLogTaskLock(lock);
		} catch (error) {
			this.captureError(info, error);
		}
	}

	private captureError(info: ScopedMemoryTaskInfo, error: unknown): void {
		this.capturedErrors.push({
			id: info.id,
			taskKind: info.taskKind,
			observationScopeId: info.observationScopeId,
			error,
			createdAt: new Date(),
		});
		while (this.capturedErrors.length > this.maxCapturedErrors) {
			this.capturedErrors.shift();
		}
	}

	private emit(event: ScopedMemoryTaskEvent): void {
		try {
			this.onEvent?.(event);
		} catch (error) {
			this.captureError(event.task, error);
		}
	}

	private cloneTaskInfo(info: ScopedMemoryTaskInfo): ScopedMemoryTaskInfo {
		return {
			...info,
			queuedAt: new Date(info.queuedAt),
			...(info.startedAt ? { startedAt: new Date(info.startedAt) } : {}),
		};
	}
}
