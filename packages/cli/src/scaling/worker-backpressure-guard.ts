/**
 * Pull-side backpressure guard for queue-mode workers.
 *
 * Pauses local Bull queue consumption when worker memory pressure crosses
 * `pauseHeapRatio` and resumes once memory drops below `resumeHeapRatio`
 * (hysteresis prevents rapid pause/resume oscillation).
 */

export interface PausableWorkerQueue {
	pause(isLocal?: boolean): Promise<void>;
	resume(isLocal?: boolean): Promise<void>;
}

export interface WorkerMemorySnapshot {
	readonly heapUsedRatio: number;
	readonly rssRatio: number;
}

export interface WorkerBackpressureConfig {
	readonly pauseHeapRatio: number;
	readonly resumeHeapRatio: number;
}

export class WorkerBackpressureGuard {
	private paused = false;

	constructor(
		private readonly queue: PausableWorkerQueue,
		private readonly sampleMemory: () => WorkerMemorySnapshot,
		private readonly config: WorkerBackpressureConfig = {
			pauseHeapRatio: 0.85,
			resumeHeapRatio: 0.72,
		},
	) {
		if (config.resumeHeapRatio >= config.pauseHeapRatio) {
			throw new RangeError('resumeHeapRatio must be strictly less than pauseHeapRatio');
		}
	}

	get isPaused(): boolean {
		return this.paused;
	}

	/** Evaluates memory pressure and pauses or resumes local worker job pulls. */
	async evaluate(): Promise<'paused' | 'resumed' | 'unchanged'> {
		const { heapUsedRatio, rssRatio } = this.sampleMemory();
		const pressure = Math.max(heapUsedRatio, rssRatio);

		if (!this.paused && pressure >= this.config.pauseHeapRatio) {
			await this.queue.pause(true);
			this.paused = true;
			return 'paused';
		}

		if (this.paused && pressure <= this.config.resumeHeapRatio) {
			await this.queue.resume(true);
			this.paused = false;
			return 'resumed';
		}

		return 'unchanged';
	}
}
