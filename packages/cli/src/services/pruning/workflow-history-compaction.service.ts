import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { GlobalConfig, WorkflowHistoryCompactionConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { WorkflowHistoryRepository } from '@n8n/db';
import type { WorkflowHistory } from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { sleep } from '@n8n/utils/sleep';
import { DateTime } from 'luxon';
import { DiffMetaData, DiffRule, RULES, SKIP_RULES } from 'n8n-workflow';

import { RelayEventMap } from '@/events/maps/relay.event-map';

import { getCompactionWindowDeltas } from './workflow-history-compaction.utils';

/** The disposable compaction keeps the newest disposable version of one author in each hour. */
export const disposableRules: DiffRule<WorkflowHistory>[] = [
	RULES.makeMergeShortTimeSpan(Time.hours.toMilliseconds),
];

export const disposableSkipRules: DiffRule<WorkflowHistory>[] = [
	(prev) => !prev.isDisposable,
	SKIP_RULES.skipDifferentUsers,
];

/** The disposable compaction leaves versions younger than this alone. */
const disposableMinimumAgeMs = Time.hours.toMilliseconds;

type CompactionResult = { seen: number; deleted: number };

type CompactionCounters = {
	workflowsProcessed: number;
	totalVersionsSeen: number;
	totalVersionsDeleted: number;
	errorCount: number;
};

/**
 * Responsible for compacting auto saved workflow history entries in the database.
 * The periodic cadence lives on the `workflow-history-compaction-optimize` and
 * `workflow-history-compaction-trim` system tasks.
 *
 * Every `optimizingTimeWindowHours` / 2 hours:
 *
 * 1. Find workflows with new versions in the time window determined
 *    by `optimizingMinimumAgeHours` and `optimizingTimeWindowHours`
 *
 * 2. For each workflow, fetch all versions in that window and remove
 *    redundant versions i.e. versions which hold no meaningful data compared
 *    to the next iteration, e.g. only change is node parameter { a: 'the quick' }
 *    to { a: 'the quick brown fox' }
 *
 * Every day:
 *
 * 1. Find workflows with new versions in the time window determined
 *    by `trimmingMinimumAgeDays` and `trimmingTimeWindowDays`
 *
 * 2. For each workflow, fetch all versions in that window and leave behind
 *    only one version every minute to ten hours, depending on the size of the
 *    workflow.
 *
 * Neither of these operations will remove active or named versions, and a version
 * followed by a version from a different author.
 *
 * This compaction happens in addition to workflow history pruning.
 *
 */
@Service()
export class WorkflowHistoryCompactionService {
	private isOptimizingHistories = false;
	private isTrimmingHistories = false;
	private isCompactingDisposableVersions = false;

	constructor(
		private readonly config: WorkflowHistoryCompactionConfig,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly eventService: EventService,
	) {
		this.logger = this.logger.scoped('workflow-history-compaction');
	}

	/**
	 * One trimming pass over long-running histories. A pass overlapping a running
	 * one is skipped, and an aborted `signal` stops the pass at the next workflow.
	 */
	async trimLongRunningHistories(signal: AbortSignal): Promise<void> {
		if (this.isTrimmingHistories) {
			this.logger.debug('Skipping trimming as there is already a running iteration');
			return;
		}
		this.isTrimmingHistories = true;

		const { startDelta, endDelta } = getCompactionWindowDeltas(
			this.config.trimmingMinimumAgeDays,
			this.config.trimmingTimeWindowDays,
			Time.days.toMilliseconds,
		);

		try {
			await this.compactHistories(
				this.startOfToday(),
				startDelta,
				endDelta,
				[
					RULES.makeMergeDependingOnSizeRule(
						new Map([
							[0, 60 * 1_000],
							[100, 10 * 60 * 1_000],
							[1000, 2 * 60 * 60 * 1_000],
							[5000, 5 * 60 * 60 * 1_000],
							[10000, 10 * 60 * 60 * 1_000],
						]),
					),
				],
				[],
				signal,
				{ workflowSizeScore: true },
			);
		} finally {
			this.isTrimmingHistories = false;
		}
	}

	/**
	 * One optimization pass over recent histories. A pass overlapping a running
	 * one is skipped, and an aborted `signal` stops the pass at the next workflow.
	 */
	async optimizeHistories(signal: AbortSignal): Promise<void> {
		if (this.isOptimizingHistories) {
			this.logger.debug('Skipping recent optimization as there is already a running iteration');
			return;
		}
		this.isOptimizingHistories = true;

		const { startDelta, endDelta } = getCompactionWindowDeltas(
			this.config.optimizingMinimumAgeHours,
			this.config.optimizingTimeWindowHours,
			Time.hours.toMilliseconds,
		);

		try {
			await this.compactHistories(
				new Date(),
				startDelta,
				endDelta,
				[RULES.mergeAdditiveChanges],
				[SKIP_RULES.makeSkipTimeDifference(20 * 60 * 1000)],
				signal,
			);
		} finally {
			this.isOptimizingHistories = false;
		}
	}

	/**
	 * One pass that thins the disposable versions of every age to one for each hour. A pass
	 * overlapping a running one is skipped, and an aborted `signal` stops the pass.
	 */
	async compactDisposableVersions(signal: AbortSignal): Promise<void> {
		if (this.isCompactingDisposableVersions) {
			this.logger.debug(
				'Skipping disposable version compaction as there is already a running iteration',
			);
			return;
		}
		this.isCompactingDisposableVersions = true;

		try {
			const startTime = Date.now();
			const olderThan = new Date(startTime - disposableMinimumAgeMs);
			const workflowIds =
				await this.workflowHistoryRepository.findWorkflowIdsWithDisposableVersions(olderThan);
			const counters = await this.compactWorkflows(
				workflowIds,
				async (workflowId) =>
					await this.workflowHistoryRepository.compactDisposableVersions(
						workflowId,
						olderThan,
						disposableRules,
						disposableSkipRules,
						signal,
					),
				signal,
				(result) => result.deleted,
			);
			const summary = { ...counters, durationMs: Date.now() - startTime, aborted: signal.aborted };
			if (counters.totalVersionsDeleted > 0) {
				this.logger.info('Compacted disposable workflow versions', summary);
			} else {
				this.logger.debug('Compacted disposable workflow versions', summary);
			}
		} finally {
			this.isCompactingDisposableVersions = false;
		}
	}

	/** Every trim pass of one day reads the same window, so a repeated pass finds nothing new. */
	private startOfToday(): Date {
		return DateTime.now().setZone(this.globalConfig.generic.timezone).startOf('day').toJSDate();
	}

	/** The window ends `endDeltaMs` before `anchor` and starts `startDeltaMs` before it. */
	private async compactHistories(
		anchor: Date,
		startDeltaMs: number,
		endDeltaMs: number,
		rules: DiffRule[],
		skipRules: DiffRule[],
		signal: AbortSignal,
		metaData: Partial<Record<keyof DiffMetaData, boolean>> = {},
	): Promise<void> {
		const compactionStartTime = Date.now();
		const allSkipRules = [...skipRules, SKIP_RULES.skipDifferentVersionedSettings];

		const startDate = new Date(anchor.getTime() - startDeltaMs);
		const endDate = new Date(anchor.getTime() - endDeltaMs);

		const startIso = startDate.toISOString();
		const endIso = endDate.toISOString();

		this.logger.debug('Starting workflow history compaction', {
			dateRange: { start: startIso, end: endIso },
			config: this.config,
		});

		const workflowIds = await this.workflowHistoryRepository.getWorkflowIdsInRange(
			startDate,
			endDate,
		);

		this.logger.debug(
			`Found ${workflowIds.length} workflows with versions between ${startIso} and ${endIso}`,
		);

		const counters = await this.compactWorkflows(
			workflowIds,
			async (workflowId) =>
				await this.workflowHistoryRepository.pruneHistory(
					workflowId,
					startDate,
					endDate,
					rules,
					allSkipRules,
					metaData,
				),
			signal,
			(result) => result.seen,
		);

		const durationMs = Date.now() - compactionStartTime;
		const payload = {
			...counters,
			durationMs,
			compactionStartTime: new Date(compactionStartTime),
			windowStartIso: startIso,
			windowEndIso: endIso,
		} satisfies RelayEventMap['history-compacted'];
		this.logger.debug('Workflow history compaction complete', payload);

		// Runs are frequent and often find no work; only report runs that did something
		if (workflowIds.length > 0) this.eventService.emit('history-compacted', payload);
	}

	/** Compacts each workflow in turn, waits after a batch of `batchWeight` or an error, and stops on abort. */
	private async compactWorkflows(
		workflowIds: string[],
		compactWorkflow: (workflowId: string) => Promise<CompactionResult>,
		signal: AbortSignal,
		batchWeight: (result: CompactionResult) => number,
	): Promise<CompactionCounters> {
		const counters: CompactionCounters = {
			workflowsProcessed: 0,
			totalVersionsSeen: 0,
			totalVersionsDeleted: 0,
			errorCount: 0,
		};
		let batchSum = 0;
		for (let index = 0; index < workflowIds.length && !signal.aborted; index++) {
			const workflowId = workflowIds[index];
			counters.workflowsProcessed += 1;

			try {
				const result = await compactWorkflow(workflowId);
				const { seen, deleted } = result;
				batchSum += batchWeight(result);
				counters.totalVersionsSeen += seen;
				counters.totalVersionsDeleted += deleted;

				this.logger.debug(`Deleted ${deleted} of ${seen} versions of workflow ${workflowId}`);
			} catch (error) {
				counters.errorCount += 1;
				this.logger.error(`Failed to prune version history of workflow ${workflowId}`, {
					error: ensureError(error),
				});

				// Sleep after error to back off
				await this.waitBetweenBatches(signal);
			}

			if (batchSum > this.config.batchSize) {
				this.logger.debug(
					`Encountered more than ${this.config.batchSize} workflow versions, waiting ${this.config.batchDelayMs * Time.milliseconds.toSeconds} second(s) before continuing.`,
				);
				this.logger.debug(
					`Compacted ${counters.workflowsProcessed} of ${workflowIds.length} workflows`,
				);
				await this.waitBetweenBatches(signal);
				batchSum = 0;
			}
		}
		if (counters.workflowsProcessed < workflowIds.length) {
			this.logger.debug(
				`Stopping workflow history compaction after ${counters.workflowsProcessed} of ${workflowIds.length} workflows, the pass was aborted`,
			);
		}
		return counters;
	}

	/** Waits out the batch delay, returning as soon as the pass is aborted. */
	private async waitBetweenBatches(signal: AbortSignal): Promise<void> {
		try {
			await sleep(this.config.batchDelayMs, signal);
		} catch {
			// `sleep` rejects only on abort, which the loop checks for on its own.
		}
	}
}
