import type { JSONObject, SerializableAgentState } from '@n8n/agents';
import { mockLogger } from '@n8n/backend-test-utils';
import type { AgentsConfig } from '@n8n/config';
import type { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { AgentBackgroundJobService } from '../../background/agent-background-job.service';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentMessageQueueRepository } from '../../repositories/agent-message-queue.repository';
import { mock } from 'vitest-mock-extended';

import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../../agent-sandbox-principal';
import type { AgentCheckpoint } from '../../entities/agent-checkpoint.entity';
import type { AgentCheckpointRepository } from '../../repositories/agent-checkpoint.repository';
import {
	CHECKPOINT_RECONCILIATION_OVERFLOW,
	N8NCheckpointStorage,
} from '../n8n-checkpoint-storage';

const suspendedState: SerializableAgentState = {
	status: 'suspended',
	persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
	messageList: { messages: [], historyIds: [], inputIds: [], responseIds: [] },
	pendingToolCalls: {
		'tc-1': {
			toolCallId: 'tc-1',
			toolName: 'approve_action',
			input: { id: 'item-1' },
			suspended: false,
		},
	},
};
const principalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' });

function makeService() {
	const repository = mock<AgentCheckpointRepository>();
	repository.create.mockImplementation((data) => Object.assign(mock<AgentCheckpoint>(), data));
	const service = new N8NCheckpointStorage(
		repository,
		mockLogger(),
		mock<AgentsConfig>({ checkpointTtlSeconds: 60 }),
		mock<TransactionRunner>(),
		mock<AgentExecutionRepository>(),
		mock<AgentExecutionThreadRepository>(),
		mock<AgentMessageQueueRepository>(),
	);

	return { service, repository };
}

describe('N8NCheckpointStorage', () => {
	it('admits chat while one tool waits for background approval and keeps its checkpoint', async () => {
		const { service, repository } = makeService();
		const call = {
			...suspendedState.pendingToolCalls['tc-1'],
			suspended: true as const,
			runId: 'run-1',
			suspendPayload: { type: 'workflow_wait' },
			resumeSchema: { type: 'object' as const },
			continuation: {
				__agentDecisionWorkflow: true,
				executionId: 'child',
				definitionHash: 'hash',
				backgroundApproval: true,
			},
		};
		const block = {
			type: 'tool-call' as const,
			state: 'pending' as const,
			toolCallId: call.toolCallId,
			toolName: call.toolName,
			input: call.input,
		};
		const providerCall = {
			...block,
			state: 'resolved' as const,
			toolCallId: 'search-1',
			toolName: 'anthropic.tool_search',
			providerExecuted: true,
			output: [],
		};
		const message = { id: 'response', role: 'assistant' as const, content: [providerCall, block] };
		const background = {
			...suspendedState,
			pendingToolCalls: { 'tc-1': call },
			messageList: {
				...suspendedState.messageList,
				messages: [message],
				responseIds: [message.id],
			},
		};
		const row = mock<AgentCheckpoint>({ state: JSON.stringify(background) });
		repository.findActiveForThread.mockResolvedValue([row]);

		await expect(service.findSuspendedForThread('agent-1', 'thread-1')).resolves.toEqual(
			background,
		);
		await expect(
			service.findSuspendedForThread('agent-1', 'thread-1', {}, { includeBackground: false }),
		).resolves.toBeNull();
		await expect(service.findBackgroundApprovalToolCalls('agent-1', 'thread-1')).resolves.toEqual([
			'tc-1',
		]);

		row.state = JSON.stringify({ ...background, status: 'running' });
		await expect(service.findBackgroundApprovalToolCalls('agent-1', 'thread-1')).resolves.toEqual([
			'tc-1',
		]);

		message.content.push({ ...block, toolCallId: 'tc-2' });
		row.state = JSON.stringify(background);
		await expect(
			service.findSuspendedForThread('agent-1', 'thread-1', {}, { includeBackground: false }),
		).resolves.toEqual(background);
	});

	it('creates new checkpoints with the storage agent as owner', async () => {
		const { service, repository } = makeService();
		const checkpoint = {
			runId: 'run-1',
			agentId: 'agent-1',
			expired: false,
			state: JSON.stringify(suspendedState),
		} as AgentCheckpoint;
		repository.findByRunId.mockResolvedValue(null);
		repository.create.mockReturnValue(checkpoint);

		await service.getStorage('agent-1').save('run-1', suspendedState);

		expect(repository.create).toHaveBeenCalledWith({
			runId: 'run-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			expired: false,
			state: JSON.stringify(suspendedState),
		});
		expect(repository.saveCheckpoint).toHaveBeenCalledWith(checkpoint, {});
	});

	it.each(['thread-1', undefined])('replaces the saved thread key with %s', async (threadId) => {
		const { service, repository } = makeService();
		const checkpoint = {
			runId: 'run-1',
			agentId: 'agent-1',
			threadId: 'previous-thread',
			expired: true,
			state: null,
		} as AgentCheckpoint;
		repository.findByRunId.mockResolvedValue(checkpoint);
		const state = {
			...suspendedState,
			persistence: threadId ? { threadId, resourceId: 'resource-1' } : undefined,
		};

		await service.getStorage('agent-1').save('run-1', state);

		expect(repository.create).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId: 'agent-1',
				threadId: threadId ?? null,
				expired: false,
				state: JSON.stringify(state),
			}),
		);
		expect(repository.saveCheckpoint).toHaveBeenCalledWith(
			expect.objectContaining({ expired: false }),
			{},
		);
	});

	it.each(['agent-2', null])(
		'rejects overwriting a checkpoint owned by %s',
		async (existingAgentId) => {
			const { service, repository } = makeService();
			repository.findByRunId.mockResolvedValue({
				runId: 'run-1',
				agentId: existingAgentId,
				expired: false,
				state: JSON.stringify(suspendedState),
			} as AgentCheckpoint);

			await expect(service.getStorage('agent-1').save('run-1', suspendedState)).rejects.toThrow(
				'owned by a different agent',
			);
			expect(repository.saveCheckpoint).not.toHaveBeenCalled();
		},
	);

	it('loads a running step checkpoint and still rejects a claimed approval', async () => {
		const { service, repository } = makeService();
		const step: SerializableAgentState = {
			...suspendedState,
			status: 'running',
			pendingToolCalls: {},
			persistence: {
				threadId: 'thread-1',
				resourceId: 'resource-1',
				hostMetadata: { n8nExecutionId: 'exec-1' },
			},
		};
		const row = {
			runId: 'run-1',
			expired: false,
			updatedAt: new Date(),
			state: JSON.stringify(step),
		} as AgentCheckpoint;
		repository.findByRunIdAndAgentId.mockResolvedValue(row);

		await expect(service.getStorage('agent-1').load('run-1')).resolves.toEqual(step);

		const claimed = {
			...step,
			pendingToolCalls: suspendedState.pendingToolCalls,
		};
		repository.findByRunIdAndAgentId.mockResolvedValue({
			...row,
			state: JSON.stringify(claimed),
		});
		await expect(service.load('run-1', 'agent-1')).rejects.toThrow(
			'This action has already been handled',
		);

		repository.findByRunIdAndAgentId.mockResolvedValue({
			...row,
			state: JSON.stringify(suspendedState),
		});
		await expect(service.load('run-1', 'agent-1')).resolves.toEqual(suspendedState);

		repository.findActiveForThread.mockResolvedValue([
			{ ...row, state: JSON.stringify(step) },
			{ ...row, runId: 'run-2', state: JSON.stringify(suspendedState) },
		]);
		await expect(
			service.findRunningStepForExecution('agent-1', 'thread-1', 'exec-1'),
		).resolves.toEqual({ runId: 'run-1', state: step });
		await expect(
			service.findRunningStepForExecution('agent-1', 'thread-1', 'other'),
		).resolves.toBeUndefined();
	});

	it('loads only a checkpoint owned by the storage agent', async () => {
		const { service, repository } = makeService();
		const storedState = JSON.stringify(suspendedState);
		repository.findByRunIdAndAgentId.mockResolvedValue({
			runId: 'run-1',
			expired: false,
			state: storedState,
		} as AgentCheckpoint);

		await expect(service.getStorage('agent-1').load('run-1')).resolves.toEqual(suspendedState);

		expect(repository.findByRunIdAndAgentId).toHaveBeenCalledWith('run-1', 'agent-1');
		expect(repository.claimForResume).not.toHaveBeenCalled();
	});

	it('claims only a checkpoint owned by the storage agent', async () => {
		const { service, repository } = makeService();
		repository.claimForResume.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		const storage = service.getStorage('agent-1');

		await expect(storage.claimForResume?.('run-1', suspendedState)).resolves.toBe(true);
		expect(repository.claimForResume).toHaveBeenCalledWith(
			'run-1',
			'agent-1',
			JSON.stringify(suspendedState),
			JSON.stringify({ ...suspendedState, status: 'running' }),
			expect.any(Date),
		);
		await expect(storage.claimForResume?.('run-1', suspendedState)).resolves.toBe(false);
	});

	it('atomically expires a suspended checkpoint for an agent', async () => {
		const { service, repository } = makeService();
		repository.cancelSuspended.mockResolvedValue(true);

		await expect(service.cancelSuspended('run-1', suspendedState, 'agent-1')).resolves.toBe(true);

		expect(repository.cancelSuspended).toHaveBeenCalledWith(
			'run-1',
			'agent-1',
			JSON.stringify(suspendedState),
		);
	});

	it('returns status only for a checkpoint owned by the agent', async () => {
		const { service, repository } = makeService();
		repository.findByRunIdAndAgentId.mockResolvedValue({
			runId: 'run-1',
			expired: false,
			state: JSON.stringify(suspendedState),
		} as AgentCheckpoint);

		await expect(service.getStatus('run-1', 'agent-1')).resolves.toEqual({
			status: 'active',
			checkpoint: suspendedState,
		});

		expect(repository.findByRunIdAndAgentId).toHaveBeenCalledWith('run-1', 'agent-1', {});
	});

	it('retains an expired checkpoint state while cancellation cleanup is pending', async () => {
		const { service, repository } = makeService();
		repository.findByRunIdAndAgentId.mockResolvedValue({
			runId: 'run-1',
			expired: true,
			state: JSON.stringify(suspendedState),
		} as AgentCheckpoint);

		await expect(service.getStatus('run-1', 'agent-1')).resolves.toEqual({
			status: 'expired',
			checkpoint: suspendedState,
		});
	});

	it('expires only a checkpoint owned by the storage agent', async () => {
		const { service, repository } = makeService();

		await service.getStorage('agent-1').delete('run-1');

		expect(repository.expireByRunIdAndAgentId).toHaveBeenCalledWith('run-1', 'agent-1');
	});

	it('returns every persisted active run for the principal workspace', async () => {
		const { service, repository } = makeService();
		const otherPrincipalHash = hashAgentSandboxPrincipal({
			type: 'n8n-user',
			userId: 'user-2',
		});
		const stateFor = (
			status: SerializableAgentState['status'],
			hash = principalHash,
		): SerializableAgentState => ({
			...suspendedState,
			status,
			persistence: {
				...suspendedState.persistence!,
				hostMetadata: encodeAgentSandboxHostMetadata({
					projectId: 'project-1',
					principalHash: hash,
				}),
			},
		});
		const checkpoint = (
			runId: string,
			state: string | null,
			overrides: Partial<AgentCheckpoint> = {},
		) =>
			({
				runId,
				agentId: 'agent-1',
				expired: false,
				state,
				updatedAt: new Date(),
				...overrides,
			}) as AgentCheckpoint;
		repository.findForSandboxReconciliation.mockResolvedValue([
			checkpoint('run-running', JSON.stringify(stateFor('running'))),
			checkpoint('run-suspended', JSON.stringify(stateFor('suspended'))),
			checkpoint('run-cancelled', JSON.stringify(stateFor('cancelled'))),
			checkpoint('run-other-principal', JSON.stringify(stateFor('running', otherPrincipalHash))),
			checkpoint('run-old', JSON.stringify(stateFor('suspended')), { updatedAt: new Date(0) }),
			checkpoint('run-expired', JSON.stringify(stateFor('running')), { expired: true }),
			checkpoint('run-malformed', '{'),
			checkpoint('run-empty', null),
		]);

		await expect(service.getActiveRunIdsForSandbox('agent-1', principalHash)).resolves.toEqual(
			new Set(['run-running', 'run-suspended', 'run-old']),
		);
	});

	it('reports overflow instead of returning a partial set of protected runs', async () => {
		const { service, repository } = makeService();
		repository.findForSandboxReconciliation.mockResolvedValue(
			Array.from({ length: 101 }, (_, index) => ({ runId: `run-${index}` }) as AgentCheckpoint),
		);

		await expect(service.getActiveRunIdsForSandbox('agent-1', principalHash)).resolves.toBe(
			CHECKPOINT_RECONCILIATION_OVERFLOW,
		);
	});

	describe('hasNoConflictingThreadResource', () => {
		const checkpoint = (overrides: Partial<AgentCheckpoint> = {}) =>
			mock<AgentCheckpoint>({
				agentId: 'agent-1',
				threadId: 'thread-1',
				state: JSON.stringify(suspendedState),
				...overrides,
			});

		it.each([
			{ name: 'allows an unused thread ID', rows: [], expected: true },
			{ name: 'allows a matching checkpoint', rows: [checkpoint()], expected: true },
			{
				name: 'rejects another agent',
				rows: [checkpoint({ agentId: 'agent-2' })],
				expected: false,
			},
			{
				name: 'rejects another resource',
				rows: [
					checkpoint({
						state: JSON.stringify({
							...suspendedState,
							persistence: { threadId: 'thread-1', resourceId: 'resource-2' },
						}),
					}),
				],
				expected: false,
			},
			{ name: 'ignores malformed state', rows: [checkpoint({ state: '{' })], expected: true },
			{ name: 'ignores cleared state', rows: [checkpoint({ state: null })], expected: true },
		])('$name', async ({ rows, expected }) => {
			const { service, repository } = makeService();
			repository.findRetainedByThreadId.mockResolvedValue(rows);

			await expect(
				service.hasNoConflictingThreadResource('agent-1', 'thread-1', 'resource-1'),
			).resolves.toBe(expected);
		});
	});

	describe('findSuspendedForThread', () => {
		const row = (runId: string, state: SerializableAgentState) =>
			({
				runId,
				agentId: 'agent-1',
				threadId: 'thread-target',
				expired: false,
				state: JSON.stringify(state),
			}) as AgentCheckpoint;

		const suspendedFor = (threadId: string, overrides: Record<string, unknown> = {}) =>
			({
				...suspendedState,
				persistence: { threadId, resourceId: 'resource-1', ...overrides },
			}) as SerializableAgentState;

		it('finds the newest parent suspension after newer ineligible checkpoints', async () => {
			const { service, repository } = makeService();
			const parent = { ...suspendedFor('thread-target'), iterationCount: 2 };
			repository.findActiveForThread.mockResolvedValue([
				row('child-run', suspendedFor('thread-target', { delegated: true })),
				row('running', { ...suspendedFor('thread-target'), status: 'running' }),
				row('wrong-state-thread', suspendedFor('thread-other')),
				row('run-target', parent),
				row('older-parent', suspendedFor('thread-target')),
			]);

			const result = await service.findSuspendedForThread('agent-1', 'thread-target');

			expect(result).toEqual(parent);
			expect(repository.findActiveForThread).toHaveBeenCalledWith(
				'agent-1',
				'thread-target',
				expect.any(Date),
				{},
			);
		});

		// A delegated child suspends under its parent's thread; the parent run
		// owns the conversation, so the child must not surface as its suspension.
		it('ignores delegated child checkpoints', async () => {
			const { service, repository } = makeService();
			repository.findActiveForThread.mockResolvedValue([
				row('child-run', suspendedFor('thread-target', { delegated: true })),
			]);

			await expect(service.findSuspendedForThread('agent-1', 'thread-target')).resolves.toBeNull();
		});

		it('ignores checkpoints that are no longer suspended, and malformed state', async () => {
			const { service, repository } = makeService();
			repository.findActiveForThread.mockResolvedValue([
				row('run-running', { ...suspendedFor('thread-target'), status: 'running' }),
				row('run-cancelled', { ...suspendedFor('thread-target'), status: 'cancelled' }),
				...['{', 'null', '', null].map((state, index) => ({
					...row(`invalid-${index}`, suspendedFor('thread-target')),
					state,
				})),
			]);

			await expect(service.findSuspendedForThread('agent-1', 'thread-target')).resolves.toBeNull();
		});
	});
});

describe('approval definition guard', () => {
	afterEach(() => Container.reset());

	function stateWith(continuation: JSONObject): SerializableAgentState {
		return {
			...suspendedState,
			pendingToolCalls: {
				call: {
					toolCallId: 'call',
					toolName: 'write',
					input: {},
					suspended: true,
					suspendPayload: {},
					resumeSchema: {},
					runId: 'run-1',
					continuation,
				},
			},
		};
	}

	function setup(state: SerializableAgentState) {
		const { service, repository } = makeService();
		const jobs = mock<AgentBackgroundJobService>();
		Container.set(AgentBackgroundJobService, jobs);
		repository.findByRunIdAndAgentId.mockResolvedValue({
			runId: 'run-1',
			expired: false,
			state: JSON.stringify(state),
		} as AgentCheckpoint);
		return { service, repository, jobs };
	}

	const decision = {
		__agentDecisionWorkflow: true,
		executionId: 'child',
		definitionHash: 'original',
	};

	it('loads a pending decision when the definition is unchanged', async () => {
		const state = stateWith(decision);
		const { service, repository, jobs } = setup(state);

		await expect(service.getStorage('agent-1', 'original').load('run-1')).resolves.toEqual(state);
		expect(repository.expireByRunIdAndAgentId).not.toHaveBeenCalled();
		expect(jobs.cancelApprovalByExecutionId).not.toHaveBeenCalled();
	});

	it('stops the approval and expires the checkpoint when the definition changed', async () => {
		const { service, repository, jobs } = setup(stateWith(decision));

		await expect(service.getStorage('agent-1', 'changed').load('run-1')).rejects.toThrow(
			'configuration changed',
		);
		expect(jobs.cancelApprovalByExecutionId).toHaveBeenCalledWith('child', 'agent-1', 'run-1');
		expect(repository.expireByRunIdAndAgentId).toHaveBeenCalledWith('run-1', 'agent-1');
		const [cancelOrder] = jobs.cancelApprovalByExecutionId.mock.invocationCallOrder;
		const [expireOrder] = repository.expireByRunIdAndAgentId.mock.invocationCallOrder;
		expect(cancelOrder).toBeLessThan(expireOrder);
	});

	it('expires the checkpoint when the approval cannot be stopped', async () => {
		const { service, repository, jobs } = setup(stateWith(decision));
		jobs.cancelApprovalByExecutionId.mockRejectedValue(new Error('stop failed'));

		await expect(service.getStorage('agent-1', 'changed').load('run-1')).rejects.toThrow(
			'configuration changed',
		);
		expect(repository.expireByRunIdAndAgentId).toHaveBeenCalledWith('run-1', 'agent-1');
	});

	it('keeps a pending call that is not a decision workflow continuation', async () => {
		const state = stateWith({ executionId: 'child', definitionHash: 'original' });
		const { service, repository, jobs } = setup(state);

		await expect(service.getStorage('agent-1', 'changed').load('run-1')).resolves.toEqual(state);
		expect(repository.expireByRunIdAndAgentId).not.toHaveBeenCalled();
		expect(jobs.cancelApprovalByExecutionId).not.toHaveBeenCalled();
	});
});
