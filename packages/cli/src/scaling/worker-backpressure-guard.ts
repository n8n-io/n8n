/**
 * Pull-side backpressure guard for queue-mode workers.
 *
 * Pauses local Bull queue consumption when worker memory pressure crosses
 * `pauseHeapRatio` and resumes once memory drops below `resumeHeapRatio`
 * (hysteresis prevents rapid pause/resume oscillation). Concurrent `evaluate()`
 * calls are serialized, and non-finite memory samples fail closed.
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
	/**
	 * Emergency RSS OOM ceiling as a fraction of the configured worker memory limit.
	 * Heap hysteresis (`pauseHeapRatio`/`resumeHeapRatio` against V8 `heap_size_limit`)
	 * drives normal pause/resume so glibc/V8 RSS retention after GC does not permanently
	 * wedge a worker; RSS only forces a pause when it crosses this emergency threshold.
	 */
	readonly emergencyRssRatio?: number;
}

const DEFAULT_EMERGENCY_RSS_RATIO = 0.95;

export class WorkerBackpressureGuard {
	private paused = false;
	private inFlight: Promise<'paused' | 'resumed' | 'unchanged'> | null = null;
	private readonly emergencyRssRatio: number;

	constructor(
		private readonly queue: PausableWorkerQueue,
		private readonly sampleMemory: () => WorkerMemorySnapshot,
		private readonly config: WorkerBackpressureConfig = {
			pauseHeapRatio: 0.85,
			resumeHeapRatio: 0.72,
			emergencyRssRatio: DEFAULT_EMERGENCY_RSS_RATIO,
		},
	) {
		this.emergencyRssRatio = config.emergencyRssRatio ?? DEFAULT_EMERGENCY_RSS_RATIO;
		if (
			!Number.isFinite(config.pauseHeapRatio) ||
			!Number.isFinite(config.resumeHeapRatio) ||
			!Number.isFinite(this.emergencyRssRatio) ||
			config.resumeHeapRatio < 0 ||
			config.pauseHeapRatio <= 0 ||
			config.pauseHeapRatio > 1 ||
			config.resumeHeapRatio >= config.pauseHeapRatio ||
			this.emergencyRssRatio <= config.resumeHeapRatio ||
			this.emergencyRssRatio > 1
		) {
			throw new RangeError(
				'pauseHeapRatio, resumeHeapRatio, and emergencyRssRatio must be finite ratios in [0, 1] with resumeHeapRatio < pauseHeapRatio and resumeHeapRatio < emergencyRssRatio',
			);
		}
	}

	get isPaused(): boolean {
		return this.paused;
	}

	/** Evaluates memory pressure and pauses or resumes local worker job pulls. */
	evaluate(): Promise<'paused' | 'resumed' | 'unchanged'> {
		const prev = this.inFlight;
		const run = prev
			? prev.then(
					() => this.evaluateSerialized(),
					() => this.evaluateSerialized(),
				)
			: this.evaluateSerialized();
		const tracked = run.finally(() => {
			if (this.inFlight === tracked) {
				this.inFlight = null;
			}
		});
		this.inFlight = tracked;
		return tracked;
	}

	private async evaluateSerialized(): Promise<'paused' | 'resumed' | 'unchanged'> {
		const { heapUsedRatio, rssRatio } = this.sampleMemory();
		const validHeap = Number.isFinite(heapUsedRatio) && heapUsedRatio >= 0 ? heapUsedRatio : null;
		const validRss = Number.isFinite(rssRatio) && rssRatio >= 0 ? rssRatio : null;

		const shouldPause =
			validHeap === null ||
			validRss === null ||
			validHeap >= this.config.pauseHeapRatio ||
			validRss >= this.emergencyRssRatio;

		if (!this.paused && shouldPause) {
			await this.queue.pause(true);
			this.paused = true;
			return 'paused';
		}

		const canResume =
			validHeap !== null &&
			validRss !== null &&
			validHeap <= this.config.resumeHeapRatio &&
			validRss < this.emergencyRssRatio;

		if (this.paused && canResume) {
			await this.queue.resume(true);
			this.paused = false;
			return 'resumed';
		}

		return 'unchanged';
	}
}
