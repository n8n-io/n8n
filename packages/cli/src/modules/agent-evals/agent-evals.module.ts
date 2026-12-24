import { Logger } from '@n8n/backend-common';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

/**
 * Agent-scoped evaluations: runs eval datasets against a real agent, persists
 * per-case results, and serves the REST surface the editor consumes.
 *
 * Main-process only — the reused tool-mock substrate can't cross a queue
 * boundary, so runs and their workflow tools stay on the main that started
 * them, also in queue mode. Loaded by default; `101_agent_evals` gates access for each user.
 */
@BackendModule({ name: 'agent-evals', instanceTypes: ['main'] })
export class AgentEvalsModule implements ModuleInterface {
	async systemTasks() {
		const { AgentEvalInterruptedRunSweepTask } = await import(
			'./agent-eval-interrupted-run-sweep.task.js'
		);
		return [AgentEvalInterruptedRunSweepTask];
	}

	async entities() {
		const { AgentGoldCase } = await import('./entities/agent-gold-case.entity.js');
		const { AgentModelDismissal } = await import('./entities/agent-model-dismissal.entity.js');
		const { AgentModelComparison } = await import('./entities/agent-model-comparison.entity.js');
		const { AgentModelComparisonRun } = await import(
			'./entities/agent-model-comparison-run.entity.js'
		);
		const { AgentModelComparisonRecording } = await import(
			'./entities/agent-model-comparison-recording.entity.js'
		);

		const { AgentQualityCheckSchedule } = await import(
			'./entities/agent-quality-check-schedule.entity.js'
		);

		return [
			AgentGoldCase,
			AgentModelDismissal,
			AgentModelComparison,
			AgentModelComparisonRun,
			AgentModelComparisonRecording,
			AgentQualityCheckSchedule,
		];
	}

	async init() {
		await import('./agent-evals.controller.js');
		await import('./agent-model-comparison.controller.js');

		// The guard keeps the reads of a baseline run here, so a comparison survives a long job.
		const { useDbReplayStore } = await import('./model-comparison/db-replay-storage.js');
		useDbReplayStore();

		const { AgentEvalRunnerService } = await import('./agent-eval-runner.service.js');
		const runner = Container.get(AgentEvalRunnerService);
		// The runner can't resume runs interrupted by a restart — sweep any left
		// over from a previous process so they don't poll as `running` forever.
		await runner.cleanupInterruptedRuns();
		// With more than one main, `AgentEvalInterruptedRunSweepTask` also ends the
		// runs of mains that are gone.

		// Same for model comparisons: a restart ends their background job. The sweep only ends comparisons
		// with no heartbeat, so it keeps the ones that another main runs. The store above is set first,
		// because the runner reads it when it is made.
		const { ModelComparisonRunner } = await import(
			'./model-comparison/model-comparison-runner.service.js'
		);
		await Container.get(ModelComparisonRunner).cleanupInterrupted();

		await this.startQualityChecks();
	}

	/**
	 * Registers the handler of the scheduled quality checks and brings their jobs in line with the
	 * schedules. Only a main runs the durable scheduler.
	 */
	private async startQualityChecks() {
		if (Container.get(InstanceSettings).instanceType !== 'main') return;

		const { QualityCheckJobRegistrar } = await import(
			'./quality-check/quality-check-job-registrar.js'
		);
		const registrar = Container.get(QualityCheckJobRegistrar);
		if (registrar.isEnabled()) {
			const { QualityCheckTaskHandler } = await import(
				'./quality-check/quality-check-task-handler.js'
			);
			const { DurableScheduler } = await import('@/scheduling/durable-scheduler.js');
			const handler = Container.get(QualityCheckTaskHandler);
			Container.get(DurableScheduler).registerTaskHandler(handler.taskType, handler);
		}

		try {
			await registrar.reconcileAll();
		} catch (error) {
			Container.get(Logger).error('[AgentEvals] Failed to reconcile the quality check jobs', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
}
