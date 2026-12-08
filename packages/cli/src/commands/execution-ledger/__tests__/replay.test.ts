import { ExecutionLedgerParkedReplayService } from '@n8n/backend-module-execution-ledger';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { FoldStepRegistry } from '@n8n/db';
import type { FoldStep } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';

import { WorkflowStatisticsFoldStep } from '@/services/workflow-statistics.fold-step';
import { ShutdownService } from '@/shutdown/shutdown.service';

import { BaseCommand } from '../../base-command';
import { ExecutionLedgerReplayCommand } from '../replay';

class FakeModuleFoldStep implements FoldStep {
	readonly name = 'fake_module_step';

	async fold() {
		return undefined;
	}
}

describe('ExecutionLedgerReplayCommand', () => {
	let command: ExecutionLedgerReplayCommand;
	let logger: ReturnType<typeof mockInstance<Logger>>;
	let moduleRegistry: ReturnType<typeof mockInstance<ModuleRegistry>>;
	let replayService: ReturnType<typeof mockInstance<ExecutionLedgerParkedReplayService>>;
	let registry: FoldStepRegistry;

	beforeEach(() => {
		vi.clearAllMocks();
		Container.reset();
		logger = mockInstance(Logger);
		moduleRegistry = mockInstance(ModuleRegistry);
		Object.defineProperty(moduleRegistry, 'eligibleModules', {
			value: ['execution-ledger', 'execution-limits'],
			configurable: true,
		});
		replayService = mockInstance(ExecutionLedgerParkedReplayService);
		mockInstance(ShutdownService);
		registry = new FoldStepRegistry();
		Container.set(FoldStepRegistry, registry);
		mockInstance(WorkflowStatisticsFoldStep, {
			name: 'workflow_statistics',
			fold: async () => undefined,
		});

		vi.spyOn(BaseCommand.prototype, 'init').mockResolvedValue(undefined);
		command = new ExecutionLedgerReplayCommand();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('init', () => {
		it('throws UserError when execution-ledger is disabled', async () => {
			Object.defineProperty(moduleRegistry, 'eligibleModules', {
				value: ['execution-limits'],
				configurable: true,
			});

			await expect(command.init()).rejects.toThrow(UserError);
			await expect(command.init()).rejects.toThrow('N8N_ENABLED_MODULES=execution-ledger');
			expect(moduleRegistry.initModules).not.toHaveBeenCalled();
		});

		it('registers workflow_statistics and the module fold steps, then initializes execution-ledger', async () => {
			mockInstance(FakeModuleFoldStep, { name: 'fake_module_step', fold: async () => undefined });
			Object.defineProperty(moduleRegistry, 'foldSteps', {
				value: [FakeModuleFoldStep],
				configurable: true,
			});

			await command.init();

			expect(registry.getAll().map((s) => s.name)).toEqual([
				'workflow_statistics',
				'fake_module_step',
			]);
			expect(moduleRegistry.initModules).toHaveBeenCalledExactlyOnceWith(expect.any(String), [
				'execution-ledger',
			]);
		});

		it('registers only workflow_statistics when no module declares fold steps', async () => {
			Object.defineProperty(moduleRegistry, 'foldSteps', { value: [], configurable: true });

			await command.init();

			expect(registry.getAll().map((s) => s.name)).toEqual(['workflow_statistics']);
			expect(moduleRegistry.initModules).toHaveBeenCalledExactlyOnceWith(expect.any(String), [
				'execution-ledger',
			]);
		});
	});

	describe('run', () => {
		it('replays a named step and logs counts for it and any remaining steps', async () => {
			registry.register({ name: 'workflow_statistics', fold: async () => undefined });
			replayService.replay.mockResolvedValue({
				step: 'workflow_statistics',
				targetSteps: ['workflow_statistics'],
				replayed: 12,
				unreadableSkipped: 0,
				remainingByStep: {
					workflow_statistics: 0,
					_unreadable: 2,
					removed_step: 4,
				},
			});
			Object.assign(command, { flags: { step: 'workflow_statistics' } });

			await command.run();

			expect(replayService.replay).toHaveBeenCalledExactlyOnceWith('workflow_statistics');
			expect(logger.info).toHaveBeenCalledWith(
				'Replayed 12 parked rows from "workflow_statistics"; 0 left.',
				{ step: 'workflow_statistics', replayed: 12, left: 0 },
			);
			expect(logger.info).toHaveBeenCalledWith('Step "_unreadable": 0 replayed; 2 left.', {
				step: '_unreadable',
				replayed: 0,
				left: 2,
				registered: true,
			});
			expect(logger.info).toHaveBeenCalledWith(
				'Step "removed_step": 0 replayed; 4 left (step is not registered).',
				{ step: 'removed_step', replayed: 0, left: 4, registered: false },
			);
		});

		it('logs unreadableSkipped when a named step skips unreadable rows', async () => {
			registry.register({ name: 'workflow_statistics', fold: async () => undefined });
			replayService.replay.mockResolvedValue({
				step: 'workflow_statistics',
				targetSteps: ['workflow_statistics'],
				replayed: 4,
				unreadableSkipped: 3,
				remainingByStep: { workflow_statistics: 0 },
			});
			Object.assign(command, { flags: { step: 'workflow_statistics' } });

			await command.run();

			expect(logger.info).toHaveBeenCalledWith(
				'Replayed 4 parked rows from "workflow_statistics"; 0 left.',
				{ step: 'workflow_statistics', replayed: 4, left: 0, unreadableSkipped: 3 },
			);
		});

		it('logs target steps when replaying _unreadable', async () => {
			replayService.replay.mockResolvedValue({
				step: '_unreadable',
				targetSteps: ['workflow_statistics', 'execution_limit_usage'],
				replayed: 5,
				unreadableSkipped: 1,
				remainingByStep: { _unreadable: 1 },
			});
			Object.assign(command, { flags: { step: '_unreadable' } });

			await command.run();

			expect(logger.info).toHaveBeenCalledWith(
				'Replayed 5 parked rows from "_unreadable" into [workflow_statistics, execution_limit_usage]; 1 left.',
				{
					step: '_unreadable',
					targetSteps: ['workflow_statistics', 'execution_limit_usage'],
					replayed: 5,
					unreadableSkipped: 1,
					left: 1,
				},
			);
		});
	});
});
