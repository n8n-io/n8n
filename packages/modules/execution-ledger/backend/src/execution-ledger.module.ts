import { ExecutionLedger } from '@n8n/backend-services';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

/**
 * Owns the `execution_ledger` and `execution_ledger_parked` tables, binds the row writer to the
 * core `ExecutionLedger`, and folds the ledger into the registered fold steps.
 * Enabled by default. Disable it with `N8N_DISABLED_MODULES=execution-ledger`.
 */
@BackendModule({ name: 'execution-ledger', instanceTypes: ['main', 'worker', 'webhook'] })
export class ExecutionLedgerModule implements ModuleInterface {
	async init() {
		const { ExecutionLedgerRowWriter } = await import('./execution-ledger-row.writer.js');
		Container.get(ExecutionLedger).setImplementation(Container.get(ExecutionLedgerRowWriter));

		await import('./execution-ended.handler.js');
	}

	async prometheusMetrics() {
		const { PrometheusExecutionLedgerMetricsService } = await import(
			'./execution-ledger-metrics.service.js'
		);
		return [PrometheusExecutionLedgerMetricsService];
	}

	async systemTasks() {
		const { ExecutionLedgerFoldTask } = await import('./fold/execution-ledger-fold.task.js');
		const { ExecutionLedgerParkedPruningTask } = await import(
			'./parked/execution-ledger-parked-pruning.task.js'
		);
		return [ExecutionLedgerFoldTask, ExecutionLedgerParkedPruningTask];
	}

	async entities() {
		const { ExecutionLedgerEntity } = await import(
			'./database/entities/execution-ledger.entity.js'
		);
		const { ExecutionLedgerParkedEntity } = await import(
			'./database/entities/execution-ledger-parked.entity.js'
		);
		return [ExecutionLedgerEntity, ExecutionLedgerParkedEntity];
	}
}
