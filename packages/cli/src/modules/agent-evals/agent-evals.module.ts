import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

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
	async entities() {
		const { AgentGoldCase } = await import('./entities/agent-gold-case.entity.js');
		const { AgentModelComparison } = await import('./entities/agent-model-comparison.entity.js');
		const { AgentModelComparisonRun } = await import(
			'./entities/agent-model-comparison-run.entity.js'
		);
		const { AgentModelComparisonRecording } = await import(
			'./entities/agent-model-comparison-recording.entity.js'
		);

		return [
			AgentGoldCase,
			AgentModelComparison,
			AgentModelComparisonRun,
			AgentModelComparisonRecording,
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
		// With more than one main, the leader also ends the runs of mains that are
		// gone. Loading the class registers its leader handlers. A main that is the
		// leader already starts the sweep here.
		const { AgentEvalInterruptedRunSweep } = await import(
			'./agent-eval-interrupted-run-sweep.service.js'
		);
		const { InstanceSettings } = await import('n8n-core');
		if (Container.get(InstanceSettings).isLeader)
			Container.get(AgentEvalInterruptedRunSweep).start();

		// Same for model comparisons: a restart ends their background job. The sweep only ends comparisons
		// with no heartbeat, so it keeps the ones that another main runs. The store above is set first,
		// because the runner reads it when it is made.
		const { ModelComparisonRunner } = await import(
			'./model-comparison/model-comparison-runner.service.js'
		);
		await Container.get(ModelComparisonRunner).cleanupInterrupted();
	}
}
