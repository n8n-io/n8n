import { Logger } from '@n8n/backend-common';
import {
	isBillableExecution,
	isInsightsProduction,
	isLedgerFact,
	type LedgerFact,
	savesTime,
} from '@n8n/backend-services';
import type { ExecutionLedgerFoldStep, ExecutionLedgerRow, OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';

import { InsightsByPeriodRepository } from './insights-by-period.repository';
import { InsightsMetadataRepository } from './insights-metadata.repository';
import { clampRuntimeMs, type HourlyDelta, TypeToNumber, type TypeUnit } from './insights-shared';

type ProductionRun = ExecutionLedgerRow & LedgerFact;

function addRun(deltas: Map<string, HourlyDelta>, run: ProductionRun, metaId: number) {
	const periodStart = new Date(run.occurredAt);
	periodStart.setUTCMinutes(0, 0, 0);
	const hour = periodStart.getTime();
	const add = (type: TypeUnit, value: number) => {
		const key = `${metaId}:${hour}:${type}`;
		const delta = deltas.get(key);
		if (delta) delta.value += BigInt(value);
		else deltas.set(key, { metaId, periodStart, type, value: BigInt(value) });
	};

	add(run.outcome === 'success' ? 'success' : 'failure', 1);
	if (isBillableExecution(run)) add('billable', 1);
	add('runtime_ms', run.outcome === 'blocked' ? 0 : clampRuntimeMs(run.runtimeMs));
	if (savesTime(run)) add('time_saved_min', run.timeSavedMin);
}

@Service()
export class InsightsFoldStep implements ExecutionLedgerFoldStep {
	readonly name = 'insights';

	constructor(
		private readonly metadata: InsightsMetadataRepository,
		private readonly periods: InsightsByPeriodRepository,
		private readonly logger: Logger,
	) {
		this.logger = logger.scoped('insights');
	}

	async fold(rows: readonly ExecutionLedgerRow[], ctx: OperationContext): Promise<undefined> {
		if (!ctx.trx) throw new UnexpectedError('Folding Insights needs an active transaction');

		const runs: ProductionRun[] = [];
		const workflowIds = new Set<string>();
		const missingProjectWorkflowIds = new Set<string>();
		const invalidDataWorkflowIds = new Set<string>();
		const noSingleOwnerWorkflowIds = new Set<string>();
		let skipped = 0;
		for (const row of rows) {
			if (!isLedgerFact(row) || !isInsightsProduction(row)) continue;
			if (row.projectId === null) {
				missingProjectWorkflowIds.add(row.entityId);
				skipped++;
				continue;
			}
			if (
				!Number.isFinite(row.occurredAt.getTime()) ||
				!Number.isInteger(row.runtimeMs) ||
				!Number.isInteger(row.timeSavedMin)
			) {
				invalidDataWorkflowIds.add(row.entityId);
				skipped++;
				continue;
			}
			runs.push(row);
			workflowIds.add(row.entityId);
		}

		const metaIds = await this.metadata.resolveFoldMetadata([...workflowIds].sort(), ctx);
		const deltas = new Map<string, HourlyDelta>();
		for (const run of runs) {
			const metaId = metaIds.get(run.entityId);
			if (metaId === undefined) {
				noSingleOwnerWorkflowIds.add(run.entityId);
				skipped++;
				continue;
			}

			addRun(deltas, run, metaId);
		}

		if (skipped > 0) {
			this.logger.warn('Skipped Insights ledger rows', {
				rows: skipped,
				invalidDataWorkflowIds: [...invalidDataWorkflowIds],
				missingProjectWorkflowIds: [...missingProjectWorkflowIds],
				noSingleOwnerWorkflowIds: [...noSingleOwnerWorkflowIds],
			});
		}
		const ordered = [...deltas.values()].sort(
			(a, b) =>
				a.metaId - b.metaId ||
				TypeToNumber[a.type] - TypeToNumber[b.type] ||
				a.periodStart.getTime() - b.periodStart.getTime(),
		);
		await this.periods.addHourlyDeltas(ordered, ctx);
		return undefined;
	}
}
