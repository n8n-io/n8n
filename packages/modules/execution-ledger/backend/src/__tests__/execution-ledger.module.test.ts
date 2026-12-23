import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { ExecutionLedger } from '@n8n/backend-services';
import { LifecycleMetadata, ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { ExecutionLedgerParkedEntity } from '../database/entities/execution-ledger-parked.entity';
import { ExecutionLedgerEntity } from '../database/entities/execution-ledger.entity';
import { ExecutionLedgerRowWriter } from '../execution-ledger-row.writer';
import { ExecutionLedgerModule } from '../execution-ledger.module';

const collector = vi.hoisted(() => ({ imported: false }));
vi.mock('../execution-ledger-metrics.service', async (importOriginal) => {
	collector.imported = true;
	return await importOriginal();
});

describe('ExecutionLedgerModule', () => {
	it('skips the collector import while the module is inactive or Prometheus is off', async () => {
		const metadata = new ModuleMetadata();
		metadata.register('execution-ledger', { class: ExecutionLedgerModule });
		const registry = new ModuleRegistry(metadata, mock(), mock(), mock(), mock());
		mockInstance(ExecutionLedgerRowWriter);
		mockInstance(ExecutionLedger);

		await registry.loadModules([]);
		expect(await registry.getPrometheusMetricsCollectors()).toEqual([]);
		expect(collector.imported).toBe(false);

		await registry.initModules('main');
		expect(collector.imported).toBe(false);

		expect(await registry.getPrometheusMetricsCollectors()).toHaveLength(1);
		expect(collector.imported).toBe(true);
	});

	it('registers the module entrypoint for main, worker and webhook instances', () => {
		const entry = Container.get(ModuleMetadata).get('execution-ledger');

		expect(entry?.class).toBe(ExecutionLedgerModule);
		expect(entry?.instanceTypes).toEqual(['main', 'worker', 'webhook']);
	});

	it('registers the ledger and parked ledger entities', async () => {
		expect(await new ExecutionLedgerModule().entities()).toEqual([
			ExecutionLedgerEntity,
			ExecutionLedgerParkedEntity,
		]);
	});

	it('binds the row writer to the core ledger service', async () => {
		const ledger = mockInstance(ExecutionLedger);
		const writer = mockInstance(ExecutionLedgerRowWriter);

		await new ExecutionLedgerModule().init();

		expect(ledger.setImplementation).toHaveBeenCalledWith(writer);
	});

	it('registers the fold and parked-pruning system tasks', async () => {
		const tasks = await new ExecutionLedgerModule().systemTasks();

		expect(tasks.map((task) => task.name)).toEqual([
			'ExecutionLedgerFoldTask',
			'ExecutionLedgerParkedPruningTask',
		]);
	});

	it('registers the ended handler for the workflow execute after event', async () => {
		await new ExecutionLedgerModule().init();

		const handlers = Container.get(LifecycleMetadata).getHandlers();

		expect(handlers).toContainEqual(
			expect.objectContaining({
				eventName: 'workflowExecuteAfter',
				methodName: 'handleWorkflowExecuteAfter',
				handlerClass: expect.objectContaining({ name: 'ExecutionEndedHandler' }),
			}),
		);
	});
});
