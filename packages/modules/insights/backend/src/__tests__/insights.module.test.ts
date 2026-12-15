import { LicenseState, Logger, ModuleRegistry, ModulesConfig } from '@n8n/backend-common';
import {
	createTeamProject,
	createWorkflow,
	mockLogger,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { InstanceType } from '@n8n/constants';
import { DataSource, FoldStepRegistry } from '@n8n/db';
import type { WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { IRun } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { InsightsCollectionService } from '../insights-collection.service';
import { InsightsCompactionTask } from '../insights-compaction.task';
import { InsightsPruningTask } from '../insights-pruning.task';
import { InsightsRaw } from '../insights-raw.entity';
import { InsightsConfig } from '../insights.config';
import { InsightsModule } from '../insights.module';

describe('InsightsModule', () => {
	let insightsModule: InsightsModule;
	let collector: InsightsCollectionService;

	beforeAll(async () => {
		await testModules.loadModules(['insights'], {
			insights: async () => await import('../insights.module.js'),
		});
		await testDb.init();
		Container.set(InstanceSettings, mock<InstanceSettings>());
		Container.set(LicenseState, mock<LicenseState>({ isInsightsSummaryLicensed: () => true }));
		collector = Container.get(InsightsCollectionService);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	beforeEach(async () => {
		await testDb.truncate(['InsightsRaw', 'InsightsMetadata', 'WorkflowEntity', 'Project']);
		Container.set(Logger, mockLogger());
		Container.set(FoldStepRegistry, new FoldStepRegistry());
		Container.set(InsightsConfig, new InsightsConfig());
		Container.get(ModulesConfig).disabledModules = [];
		insightsModule = new InsightsModule();
		Container.set(InsightsModule, insightsModule);
	});

	it('does not stop the collector or warn about fallback if the module never started', async () => {
		Object.assign(Container.get(InstanceSettings), { instanceType: 'main' });
		Container.get(InsightsConfig).useExecutionLedger = true;
		Container.get(ModulesConfig).disabledModules = ['execution-ledger'];
		const shutdown = vi.spyOn(collector, 'shutdown');

		await insightsModule.shutdown();

		expect(shutdown).not.toHaveBeenCalled();
		expect(Container.get(Logger).warn).not.toHaveBeenCalled();
	});

	it('keeps the compaction and pruning tasks in ledger mode', async () => {
		Container.get(InsightsConfig).useExecutionLedger = true;
		await expect(insightsModule.systemTasks()).resolves.toEqual([
			InsightsCompactionTask,
			InsightsPruningTask,
		]);
	});

	it.each<InstanceType>(['main', 'webhook', 'worker'])(
		'does not start or stop the raw collector on %s in ledger mode',
		async (instanceType) => {
			Object.assign(Container.get(InstanceSettings), { instanceType });
			Container.get(InsightsConfig).useExecutionLedger = true;
			const init = vi.spyOn(collector, 'init');
			const shutdown = vi.spyOn(collector, 'shutdown');

			// Only mains register steps. Replay stops here, before normal module init.
			if (instanceType === 'main') {
				await Container.get(ModuleRegistry).registerFoldSteps();
				expect(
					Container.get(FoldStepRegistry)
						.getAll()
						.map((step) => step.name),
				).toEqual(['insights']);
			}
			await insightsModule.init();
			await expect(insightsModule.settings()).resolves.toMatchObject({ summary: true });
			await insightsModule.shutdown();

			expect(init).not.toHaveBeenCalled();
			expect(shutdown).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ instanceType: 'main', fallback: false },
		{ instanceType: 'webhook', fallback: false },
		{ instanceType: 'worker', fallback: false },
		{ instanceType: 'main', fallback: true },
		{ instanceType: 'webhook', fallback: true },
	])(
		'uses raw collection only on mains and webhooks ($instanceType, disabled ledger fallback: $fallback)',
		async ({ instanceType, fallback }) => {
			if (fallback) {
				Container.get(InsightsConfig).useExecutionLedger = true;
				Container.get(ModulesConfig).disabledModules = ['execution-ledger'];
			}
			Object.assign(Container.get(InstanceSettings), { instanceType });
			if (instanceType === 'main') await Container.get(ModuleRegistry).registerFoldSteps();
			expect(Container.get(FoldStepRegistry).getAll()).toEqual([]);

			const workflow = await createWorkflow({}, await createTeamProject());
			await insightsModule.init();
			await collector.handleWorkflowExecuteAfter(
				mock<WorkflowExecuteAfterContext>({
					workflow,
					source: undefined,
					runData: mock<IRun>({
						mode: 'trigger',
						status: 'success',
						startedAt: new Date(0),
						stoppedAt: new Date(100),
					}),
				}),
			);
			await insightsModule.shutdown();

			if (fallback) {
				expect(Container.get(Logger).warn).toHaveBeenCalledWith(
					expect.stringContaining('disabled'),
				);
			}
			const rows = await Container.get(DataSource).getRepository(InsightsRaw).find();
			expect(rows.map((row) => row.type).sort()).toEqual(
				instanceType === 'worker' ? [] : ['billable', 'runtime_ms', 'success', 'time_saved_min'],
			);
		},
	);
});
