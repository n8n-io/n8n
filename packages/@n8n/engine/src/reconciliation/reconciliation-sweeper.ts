import type { EngineLogger } from '../logging';
import type { BoundedReconciliationGuard } from './reconciliation-dlq';
import type { Detector, Finding, Repairs } from './reconciliation.types';

/** How often a detector runs, unless the host sets another value. */
export const DEFAULT_RECONCILIATION_INTERVAL_MS = 60_000;

/** The most rows that one pass of a detector reads. */
export const DEFAULT_RECONCILIATION_BATCH_SIZE = 500;

type RepairOutcome = 'repaired' | 'unchanged' | 'failed';

/**
 * Finds the rows that a failure left in a stuck state, and repairs them.
 *
 * The sweeper owns the timers. It runs each detector at the interval of that
 * detector, and it passes each finding to the repair of its kind. It reads only
 * the kind of a finding, so it has no knowledge of executions or steps.
 *
 * The passes of one detector do not overlap: the sweeper sets the next timer
 * after the current pass ends. An error in one finding or in one detector is
 * logged, and the other findings and detectors continue.
 */
export class ReconciliationSweeper {
	private readonly timers = new Map<Detector, NodeJS.Timeout>();
	/** The passes in progress, so `stop` can wait for them. */
	private readonly passes = new Set<Promise<void>>();
	private readonly failureAttempts = new Map<string, number>();
	private stopped = true;
	private stopRequested = false;

	constructor(
		private readonly detectors: readonly Detector[],
		private readonly repairs: Repairs,
		private readonly logger: EngineLogger,
		private readonly dlqGuard?: BoundedReconciliationGuard,
	) {}

	/** Does nothing when the sweeper is already started, so each detector has one timer. */
	start(): void {
		if (!this.stopped) return;
		this.stopped = false;
		this.stopRequested = false;
		this.detectors.forEach((detector) => this.schedule(detector));
	}

	/** Clears the timers and waits for the passes in progress. */
	async stop(): Promise<void> {
		this.stopped = true;
		this.stopRequested = true;
		this.timers.forEach((timer) => clearTimeout(timer));
		this.timers.clear();
		await Promise.all(this.passes);
	}

	private schedule(detector: Detector): void {
		if (this.stopped) return;
		const timer = setTimeout(() => {
			const pass = this.runPass(detector).finally(() => {
				this.passes.delete(pass);
				this.schedule(detector);
			});
			this.passes.add(pass);
		}, detector.intervalMs);
		// The timer must not keep the process alive.
		timer.unref();
		this.timers.set(detector, timer);
	}

	/** Never rejects: a rejected pass would stop the timer chain of its detector. */
	async runPass(detector: Detector): Promise<void> {
		const at = new Date();
		try {
			const findings = await detector.detect(at);
			if (findings.length === 0) return;

			const counts: Record<RepairOutcome, number> = { repaired: 0, unchanged: 0, failed: 0 };
			for (const finding of findings) {
				// The queues stop after the sweeper, so a repair after `stop` could publish too late.
				if (this.stopRequested) break;
				counts[await this.repair(finding, at)] += 1;
			}
			this.logger.info('Reconciliation pass finished', {
				detector: detector.name,
				found: findings.length,
				...counts,
			});
		} catch (error) {
			this.logger.error('Reconciliation pass failed', { detector: detector.name, error });
		}
	}

	private async repair<K extends Finding['kind']>(
		finding: Extract<Finding, { kind: K }>,
		at: Date,
	): Promise<RepairOutcome> {
		const findingRecord = finding as {
			kind: string;
			executionId?: string;
			stepId?: string;
			id?: string;
		};
		const findingId =
			findingRecord.executionId ?? findingRecord.stepId ?? findingRecord.id ?? 'unknown';
		const findingKey = `${findingRecord.kind}:${findingId}`;
		try {
			const repair = this.repairs[finding.kind];
			if (repair === undefined) {
				this.logger.error('Reconciliation finding has no repair', { finding });
				return 'failed';
			}
			const repaired =
				typeof repair === 'function'
					? await (repair as (f: typeof finding, t: Date) => Promise<boolean>)(finding, at)
					: await repair.apply(finding, at);
			this.failureAttempts.delete(findingKey);
			return repaired ? 'repaired' : 'unchanged';
		} catch (error) {
			this.logger.error('Reconciliation repair failed', { finding, error });
			if (this.dlqGuard) {
				const priorAttempts = this.failureAttempts.get(findingKey) ?? 0;
				try {
					const outcome = await this.dlqGuard.evaluateAttempt({
						executionId: findingId,
						workflowId: findingRecord.kind,
						priorAttempts,
						error: { message: error instanceof Error ? error.message : String(error) },
						now: at,
					});
					if (outcome.action === 'dead_letter') {
						this.failureAttempts.delete(findingKey);
					} else {
						this.failureAttempts.set(findingKey, outcome.attempt);
					}
				} catch (dlqError) {
					this.logger.error('Reconciliation DLQ recording failed', { finding, error: dlqError });
				}
			}
			return 'failed';
		}
	}
}
