import { mockLogger } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';

import {
	AGENT_EXECUTION_LIVENESS_GRACE_MS,
	AGENT_EXECUTION_OWNER_GONE_GRACE_MS,
	AgentExecutionLiveness,
} from '../agent-execution-liveness';
import type { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import type { AgentExecutionService } from '../agent-execution.service';
import { AgentInterruptedExecutionSweeper } from '../agent-interrupted-execution-sweeper';
import type { AgentBackgroundJobService } from '../background/agent-background-job.service';
import type { AgentWakeService } from '../background/agent-wake.service';
import type { AgentExecution } from '../entities/agent-execution.entity';
import type { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import { testCluster, type TestClusterOptions } from './test-utils/cluster';

/**
 * Without `cluster`, a mocked liveness returns one fixed cutoff. With
 * `cluster`, the real liveness rules of that topology apply.
 */
function setup(options: { cluster?: TestClusterOptions } = {}) {
	const repository = mock<AgentExecutionRepository>();
	const executionService = mock<AgentExecutionService>();
	const backgroundJobService = mock<AgentBackgroundJobService>();
	const agentWakeService = mock<AgentWakeService>();
	const logger = mockLogger();
	const cluster = testCluster(options.cluster);
	let liveness: AgentExecutionLiveness;
	if (options.cluster) {
		liveness = new AgentExecutionLiveness(cluster);
	} else {
		const cutoff = new Date('2026-01-01T00:00:00.000Z');
		const fixed = mock<AgentExecutionLiveness>();
		fixed.abandonedBefore.mockReturnValue(cutoff);
		fixed.ownerGoneAbandonedBefore.mockReturnValue(cutoff);
		liveness = fixed;
	}
	const orchestrator = mock<AgentExecutionOrchestratorService>();
	const sweeper = new AgentInterruptedExecutionSweeper(
		logger,
		repository,
		executionService,
		backgroundJobService,
		agentWakeService,
		liveness,
		cluster,
		orchestrator,
	);
	return {
		sweeper,
		repository,
		executionService,
		orchestrator,
		backgroundJobService,
		agentWakeService,
		logger: logger.scoped('agents'),
	};
}

function staleExecution(id: string): AgentExecution {
	return {
		id,
		threadId: `thread-${id}`,
		status: 'running',
		startedAt: new Date(0),
		updatedAt: new Date(0),
	} as AgentExecution;
}

describe('AgentInterruptedExecutionSweeper', () => {
	it('claims a stale execution and resumes it on this process', async () => {
		const { sweeper, repository, executionService, orchestrator } = setup();
		const execution = staleExecution('execution-1');
		repository.findRunning.mockResolvedValue([execution]);
		repository.claimStaleRunning.mockResolvedValue(true);

		await sweeper.sweep();

		expect(repository.claimStaleRunning).toHaveBeenCalledWith(
			execution.id,
			new Date('2026-01-01T00:00:00.000Z'),
			null,
		);
		expect(executionService.reattachExecution).toHaveBeenCalledWith(execution.id);
		expect(orchestrator.resumeInterruptedExecution).toHaveBeenCalledWith(execution);
		expect(executionService.finalizeInterruptedExecution).not.toHaveBeenCalled();
	});

	it('leaves a stale execution running when another process claimed it', async () => {
		const { sweeper, repository, executionService, orchestrator } = setup();
		repository.findRunning.mockResolvedValue([staleExecution('execution-1')]);
		repository.claimStaleRunning.mockResolvedValue(false);

		await sweeper.sweep();

		expect(executionService.reattachExecution).not.toHaveBeenCalled();
		expect(orchestrator.resumeInterruptedExecution).not.toHaveBeenCalled();
		expect(executionService.finalizeInterruptedExecution).not.toHaveBeenCalled();
	});

	it('leaves an execution that is newer than the liveness cutoff running', async () => {
		const { sweeper, repository, executionService } = setup();
		repository.findRunning.mockResolvedValue([
			{
				id: 'execution-1',
				threadId: 'thread-1',
				status: 'running',
				startedAt: new Date(0),
				updatedAt: new Date('2026-01-01T00:00:01.000Z'),
			} as AgentExecution,
		]);

		await sweeper.sweep();

		expect(repository.claimStaleRunning).not.toHaveBeenCalled();
		expect(executionService.finalizeInterruptedExecution).not.toHaveBeenCalled();
	});

	describe('owner check', () => {
		const now = new Date('2026-01-01T00:10:00.000Z');
		const queueCluster = (activeInstanceKeys: string[]) => ({
			queue: true,
			instanceKey: 'main-a',
			activeInstanceKeys,
		});
		const ownedRow = (ownerKey: string, secondsAgo: number) =>
			({
				id: `execution-${ownerKey}`,
				threadId: 'thread-1',
				status: 'running',
				startedAt: new Date(0),
				updatedAt: new Date(now.getTime() - secondsAgo * 1000),
				ownerKey,
			}) as AgentExecution;

		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(now);
		});

		afterEach(() => vi.useRealTimers());

		it('resumes a turn whose owner left the registry after the short grace', async () => {
			const { sweeper, repository, executionService, orchestrator } = setup({
				cluster: queueCluster(['main-a']),
			});
			const row = ownedRow('worker-gone', 80);
			repository.findRunning.mockResolvedValue([row]);
			repository.claimStaleRunning.mockResolvedValue(true);

			await sweeper.sweep();

			expect(repository.claimStaleRunning).toHaveBeenCalledWith(
				row.id,
				new Date(now.getTime() - AGENT_EXECUTION_OWNER_GONE_GRACE_MS),
				'main-a',
			);
			expect(executionService.reattachExecution).toHaveBeenCalledWith(row.id);
			expect(orchestrator.resumeInterruptedExecution).toHaveBeenCalledWith(row);
		});

		it('resumes a turn whose owner is alive only after the liveness grace', async () => {
			const { sweeper, repository, executionService, orchestrator } = setup({
				cluster: queueCluster(['main-a', 'worker-b']),
			});
			const row = ownedRow('worker-b', 100);
			repository.findRunning.mockResolvedValue([row]);
			repository.claimStaleRunning.mockResolvedValue(true);

			await sweeper.sweep();

			expect(repository.claimStaleRunning).toHaveBeenCalledWith(
				row.id,
				new Date(now.getTime() - AGENT_EXECUTION_LIVENESS_GRACE_MS),
				'main-a',
			);
			expect(executionService.reattachExecution).toHaveBeenCalledWith(row.id);
			expect(orchestrator.resumeInterruptedExecution).toHaveBeenCalledWith(row);
		});

		it('keeps a turn whose owner left the registry but still heartbeats the row', async () => {
			const { sweeper, repository, executionService } = setup({
				cluster: queueCluster(['main-a']),
			});
			repository.findRunning.mockResolvedValue([ownedRow('worker-gone', 10)]);

			await sweeper.sweep();

			expect(repository.claimStaleRunning).not.toHaveBeenCalled();
			expect(executionService.finalizeInterruptedExecution).not.toHaveBeenCalled();
		});

		it('uses the liveness grace for a turn whose owner is alive', async () => {
			const { sweeper, repository, executionService } = setup({
				cluster: queueCluster(['main-a', 'worker-b']),
			});
			repository.findRunning.mockResolvedValue([ownedRow('worker-b', 50)]);

			await sweeper.sweep();

			expect(repository.claimStaleRunning).not.toHaveBeenCalled();
			expect(executionService.finalizeInterruptedExecution).not.toHaveBeenCalled();
		});

		it('ignores the registry when its read does not contain this process', async () => {
			const { sweeper, repository, executionService } = setup({
				cluster: queueCluster([]),
			});
			repository.findRunning.mockResolvedValue([ownedRow('worker-b', 50)]);

			await sweeper.sweep();

			expect(repository.claimStaleRunning).not.toHaveBeenCalled();
			expect(executionService.finalizeInterruptedExecution).not.toHaveBeenCalled();
		});
	});

	it('always runs full reconciliation so sub-agent and workflow jobs never strand', async () => {
		const { sweeper, repository, backgroundJobService } = setup();
		repository.findRunning.mockResolvedValue([]);
		await sweeper.sweep();
		expect(backgroundJobService.reconcile).toHaveBeenCalled();
	});

	it('checks for pending job results after reconciliation', async () => {
		const { sweeper, repository, agentWakeService } = setup();
		repository.findRunning.mockResolvedValue([]);

		await sweeper.sweep();

		expect(agentWakeService.drainUnconsumed).toHaveBeenCalled();
	});

	it('stops before the next execution once the run is told to abort', async () => {
		const { sweeper, repository, orchestrator } = setup();
		const run = new AbortController();
		repository.findRunning.mockResolvedValue([
			staleExecution('execution-1'),
			staleExecution('execution-2'),
		]);
		repository.claimStaleRunning.mockResolvedValue(true);
		orchestrator.resumeInterruptedExecution.mockImplementation(async () => {
			run.abort();
		});

		await sweeper.sweep(run.signal);

		expect(repository.claimStaleRunning).toHaveBeenCalledTimes(1);
		expect(orchestrator.resumeInterruptedExecution).toHaveBeenCalledTimes(1);
	});

	it('skips reconciliation and wake drain once the run is told to abort', async () => {
		const { sweeper, repository, orchestrator, backgroundJobService, agentWakeService } = setup();
		const run = new AbortController();
		repository.findRunning.mockResolvedValue([staleExecution('execution-1')]);
		repository.claimStaleRunning.mockResolvedValue(true);
		orchestrator.resumeInterruptedExecution.mockImplementation(async () => {
			run.abort();
		});

		await sweeper.sweep(run.signal);

		expect(backgroundJobService.reconcile).not.toHaveBeenCalled();
		expect(agentWakeService.drainUnconsumed).not.toHaveBeenCalled();
	});

	it('skips the wake drain and logs the stop once reconciliation aborts the run', async () => {
		const { sweeper, repository, backgroundJobService, agentWakeService, logger } = setup();
		const run = new AbortController();
		repository.findRunning.mockResolvedValue([]);
		backgroundJobService.reconcile.mockImplementation(async () => {
			run.abort();
		});

		await sweeper.sweep(run.signal);

		expect(agentWakeService.drainUnconsumed).not.toHaveBeenCalled();
		expect(logger.debug).toHaveBeenCalledWith('Stopped the interrupted execution sweep early', {
			before: 'drain',
		});
	});

	it('hands the signal to reconciliation', async () => {
		const { sweeper, repository, backgroundJobService } = setup();
		const { signal } = new AbortController();
		repository.findRunning.mockResolvedValue([]);

		await sweeper.sweep(signal);

		expect(backgroundJobService.reconcile).toHaveBeenCalledWith(signal);
	});
});
