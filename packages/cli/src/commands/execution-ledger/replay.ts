import { FoldStepRegistry, UNREADABLE_ROWS_STEP } from '@n8n/db';
import { Command } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { z } from 'zod';

import { BaseCommand } from '../base-command';

const flagsSchema = z.object({
	step: z
		.string()
		.trim()
		.min(1)
		.describe(
			'Name of the fold step to replay, or _unreadable to replay unreadable rows into every registered step',
		),
});

@Command({
	name: 'execution-ledger:replay',
	description:
		'Replay parked execution ledger rows for one fold step, or _unreadable rows into every registered step',
	examples: ['--step workflow_statistics', '--step _unreadable'],
	flagsSchema,
})
export class ExecutionLedgerReplayCommand extends BaseCommand<z.infer<typeof flagsSchema>> {
	override needsNodeTypes = false;

	override async init(): Promise<void> {
		await super.init();

		if (!this.moduleRegistry.eligibleModules.includes('execution-ledger')) {
			throw new UserError(
				'The execution-ledger module is disabled. Enable it with N8N_ENABLED_MODULES=execution-ledger and run this command again.',
			);
		}

		await this.registerCoreFoldSteps();
		await this.initExecutionLedger();

		// Register the fold step directly: initializing the module would start the limits snapshot and usage cache (LicenseState queries, refresh timers) that replay does not need.
		if (this.moduleRegistry.eligibleModules.includes('execution-limits')) {
			const { ExecutionLimitUsageFoldStep } = await import('@n8n/backend-module-execution-limits');
			Container.get(FoldStepRegistry).register(Container.get(ExecutionLimitUsageFoldStep));
		}
	}

	async run(): Promise<void> {
		const { ExecutionLedgerParkedReplayService } = await import(
			'@n8n/backend-module-execution-ledger'
		);
		const replayService = Container.get(ExecutionLedgerParkedReplayService);
		const result = await replayService.replay(this.flags.step);
		const stepRegistry = Container.get(FoldStepRegistry);

		const leftForStep = result.remainingByStep[result.step] ?? 0;
		const isUnreadable = result.step === UNREADABLE_ROWS_STEP;
		const into = isUnreadable ? ` into [${result.targetSteps.join(', ')}]` : '';
		this.logger.info(
			`Replayed ${result.replayed} parked rows from "${result.step}"${into}; ${leftForStep} left.`,
			{
				step: result.step,
				replayed: result.replayed,
				left: leftForStep,
				...(isUnreadable && { targetSteps: result.targetSteps }),
				...((isUnreadable || result.unreadableSkipped > 0) && {
					unreadableSkipped: result.unreadableSkipped,
				}),
			},
		);

		const otherSteps = Object.entries(result.remainingByStep)
			.filter(([step, count]) => step !== result.step && count > 0)
			.sort(([a], [b]) => a.localeCompare(b));

		for (const [step, left] of otherSteps) {
			const registered = step === UNREADABLE_ROWS_STEP || stepRegistry.get(step) !== undefined;
			const suffix = registered ? '' : ' (step is not registered)';
			this.logger.info(`Step "${step}": 0 replayed; ${left} left${suffix}.`, {
				step,
				replayed: 0,
				left,
				registered,
			});
		}
	}

	async catch(error: Error): Promise<void> {
		// `BaseCommand.finally` logs `error.message` and exits with code 1.
		if (error instanceof UserError) return;
		this.logError(error, 'Error replaying parked execution ledger rows.');
	}

	override async finally(error: Error | undefined): Promise<void> {
		if (!this.shutdownService.isShuttingDown()) {
			this.shutdownService.shutdown();
		}
		await this.shutdownService.waitForShutdown();
		await super.finally(error);
	}
}
