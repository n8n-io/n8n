import { mockLogger } from '@n8n/backend-test-utils';
import type { AgentIntegrationConfig } from '@n8n/api-types';
import type { User, UserRepository } from '@n8n/db';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import { userHasScopes } from '@/permissions.ee/check-access';

import type { AgentChatExecutionService } from '../agent-chat-execution.service';
import {
	AgentExecutionInterruptedError,
	INTERRUPTED_REPLY_TEXT,
} from '../agent-execution-interrupted.error';
import type { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import type { AgentExecutionService } from '../agent-execution.service';
import { AgentMessageQueueConsumer } from '../agent-message-queue-consumer.service';
import { AgentsCredentialProvider } from '../adapters/agents-credential-provider';
import { AgentN8nChatUnavailableError } from '../agent-n8n-chat-unavailable.error';
import type { AgentMessageQueueService, ClaimedAgentMessage } from '../agent-message-queue.service';
import type { AgentQueuedTestStreamService } from '../agent-queued-test-stream.service';
import type { AgentTestRunService } from '../agent-test-run.service';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentMessageQueue } from '../entities/agent-message-queue.entity';
import type { AgentMessageEntity } from '../entities/agent-message.entity';
import type { AgentChatBridge } from '../integrations/agent-chat-bridge';
import type { ChatIntegrationService } from '../integrations/chat-integration.service';
import type { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import type { SystemAgentExecutionService } from '../system-agents/system-agent-execution.service';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';
import type { AgentQueueDispatch, QueuedIntegrationMessage } from '../types/agent-queued-message';
import type { AgentClusterService } from '../agent-cluster.service';
import { TURN_PRIORITY } from '../queue/agent-turn-gate.service';
import type { AgentTurnClaim, AgentTurnGate } from '../queue/agent-turn-gate.service';
import type { AgentTurnPlacement } from '../queue/agent-turn-placement.service';
import type { AgentTurnQueue } from '../queue/agent-turn-queue.service';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

describe('AgentMessageQueueConsumer', () => {
	const queue = mock<AgentMessageQueueService>();
	const repository = mock<AgentMessageQueueRepository>();
	const executions = mock<AgentExecutionService>();
	const streams = mock<AgentQueuedTestStreamService>();
	const testRuns = mock<AgentTestRunService>();
	const users = mock<UserRepository>();
	const chatExecutions = mock<AgentChatExecutionService>();
	const integrations = mock<ChatIntegrationService>();
	const orchestrator = mock<AgentExecutionOrchestratorService>();
	const sender = { send: vi.fn(), close: vi.fn(async () => {}) };
	const systemAgentExecution = mock<SystemAgentExecutionService>();
	let placement: ReturnType<typeof mock<AgentTurnPlacement>>;
	let gate: ReturnType<typeof mock<AgentTurnGate>>;
	const turnQueue = mock<AgentTurnQueue>();
	let cluster: ReturnType<typeof mock<AgentClusterService>>;
	let systemAgents: SystemAgentRegistry;
	let turnClaim: ReturnType<typeof mock<AgentTurnClaim>>;
	let consumer: AgentMessageQueueConsumer;

	function claim(threadId: string, integration = false): ClaimedAgentMessage {
		const payload: ClaimedAgentMessage['payload'] = integration
			? mock<QueuedIntegrationMessage>({
					kind: 'integration',
					message: 'input',
					credentialId: 'credential',
					platformThreadId: 'slack:channel:thread',
					messageContext: {
						platform: 'slack',
						integrationConnectionId: 'slack:credential',
						target: { type: 'thread', threadId: 'slack:channel:thread' },
						updatedAt: '2026-06-01T12:00:00.000Z',
					},
				})
			: { kind: 'preview', message: 'input', resourceId: 'draft-chat:user' };
		return {
			payload,
			item: mock<AgentMessageQueue>({
				id: threadId,
				threadId,
				message: mock<AgentMessageEntity>({ origin: { source: integration ? 'slack' : 'chat' } }),
				payload: integration
					? mock<AgentQueueDispatch>({ kind: 'integration', credentialId: 'credential' })
					: { kind: 'preview' },
			}),
			thread: mock<AgentExecutionThread>({
				id: threadId,
				agentId: 'agent',
				projectId: 'project',
				ownerId: integration ? null : 'user',
				testTaskId: null,
			}),
			admission: {
				executionId: `execution-${threadId}`,
				startedAt: new Date(),
				inputMessageIds: ['message-1'],
			},
			recording: {
				threadId,
				resourceId: 'draft-chat:user',
				agentId: 'agent',
				agentName: 'Agent',
				projectId: 'project',
				userMessage: 'input',
				source: integration ? 'slack' : 'chat',
				access: { accessScope: 'user', ownerId: 'user' },
			},
		};
	}

	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(userHasScopes).mockResolvedValue(true);
		systemAgents = new SystemAgentRegistry();
		users.findByIdWithRole.mockResolvedValue(mock<User>({ id: 'user', disabled: false }));
		repository.findThreadIds.mockResolvedValue([]);
		executions.getAbortSignal.mockImplementation(() => new AbortController().signal);
		streams.createSender.mockReturnValue(sender);
		chatExecutions.withTurnLock.mockImplementation(
			async (_threadId, action) => await action(new AbortController().signal),
		);
		chatExecutions.settle.mockImplementation(async (_id, finalize) => await finalize());
		testRuns.prepareDraftRun.mockResolvedValue({
			status: 'ready',
			sessionId: 'session',
			sessionMode: 'existing',
		});
		testRuns.executePreparedDraftRun.mockResolvedValue({
			status: 'completed',
			response: '',
			executionId: 'execution-session',
		});
		placement = mock<AgentTurnPlacement>({ dispatchEnabled: false });
		gate = mock<AgentTurnGate>({ hasHeldTurns: false });
		turnClaim = mock<AgentTurnClaim>();
		placement.claimQueued.mockResolvedValue(turnClaim);
		placement.workersAvailable.mockResolvedValue(false);
		gate.outsideClaims.mockImplementation(async (fn) => await fn());
		turnQueue.enqueueDrain.mockResolvedValue();
		cluster = mock<AgentClusterService>({ isLeader: true, isWorker: false, isMain: true });
		consumer = new AgentMessageQueueConsumer(
			queue,
			repository,
			executions,
			streams,
			testRuns,
			users,
			mock<CredentialsService>(),
			chatExecutions,
			integrations,
			orchestrator,
			mockLogger(),
			systemAgents,
			systemAgentExecution,
			placement,
			turnQueue,
			cluster,
			gate,
		);
	});

	afterEach(() => consumer.stop());

	describe('agent queue mode', () => {
		it('leaves a message pending when placement keeps it for a worker', async () => {
			const item = claim('session');
			placement.claimQueued.mockResolvedValue(undefined);
			repository.findThreadIds.mockResolvedValue(['session']);
			let accepted: boolean | undefined;
			queue.claimNext.mockImplementation(async (_threadId, canConsume) => {
				accepted = await canConsume(item.item, item.thread, {});
				return null;
			});
			consumer.start();
			await vi.waitFor(() => expect(accepted).toBe(false));
			expect(chatExecutions.register).not.toHaveBeenCalled();
		});

		it('releases the place of a claimed message once its execution started', async () => {
			const item = claim('session');
			repository.findThreadIds.mockResolvedValue(['session']);
			queue.claimNext
				.mockImplementationOnce(async (_threadId, canConsume) => {
					expect(await canConsume(item.item, item.thread, {})).toBe(true);
					expect(turnClaim.release).not.toHaveBeenCalled();
					return item;
				})
				.mockResolvedValue(null);
			testRuns.executePreparedDraftRun.mockImplementation(async () => {
				// The running execution counts now, not the claim.
				expect(turnClaim.release).toHaveBeenCalled();
				return { status: 'completed', response: '', executionId: 'execution-session' };
			});
			consumer.start();
			await vi.waitFor(() => expect(testRuns.executePreparedDraftRun).toHaveBeenCalledOnce());
		});

		it('releases the place when the claim of the message fails', async () => {
			const item = claim('session');
			repository.findThreadIds.mockResolvedValue(['session']);
			queue.claimNext.mockImplementationOnce(async (_threadId, canConsume) => {
				expect(await canConsume(item.item, item.thread, {})).toBe(true);
				throw new Error('Commit failed');
			});
			consumer.start();
			await vi.waitFor(() => expect(turnClaim.release).toHaveBeenCalled());
		});

		it('takes no place for an integration message whose bridge is not available', async () => {
			const item = claim('session', true);
			repository.findThreadIds.mockResolvedValue(['session']);
			repository.findPublishedConnection.mockResolvedValue(
				mock<AgentIntegrationConfig>({ type: 'slack', credentialId: 'credential' }),
			);
			integrations.acquireQueueBridge.mockReturnValue(undefined);
			let accepted: boolean | undefined;
			queue.claimNext.mockImplementationOnce(async (_threadId, canConsume) => {
				accepted = await canConsume(item.item, item.thread, {});
				return null;
			});
			consumer.start();
			await vi.waitFor(() => expect(accepted).toBe(false));
			expect(placement.claimQueued).not.toHaveBeenCalled();
		});

		it('leaves a message of a main-only platform to a main without touching its connection on a worker', async () => {
			Object.assign(cluster, { isWorker: true, isMain: false });
			const item = claim('session', true);
			item.item.message.origin = { source: 'discord' };
			placement.claimQueued.mockResolvedValue(undefined);
			let accepted: boolean | undefined;
			queue.claimNext.mockImplementationOnce(async (_threadId, canConsume) => {
				accepted = await canConsume(item.item, item.thread, {});
				return null;
			});
			consumer.startOnWorker();
			await consumer.drainForJob('session');
			expect(accepted).toBe(false);
			expect(placement.claimQueued).toHaveBeenCalledWith(
				'integration',
				expect.anything(),
				'discord',
			);
			expect(repository.findPublishedConnection).not.toHaveBeenCalled();
			expect(integrations.warmBridge).not.toHaveBeenCalled();
		});

		it('scans the queue when a turn ends on a main that holds turns', async () => {
			Object.assign(gate, { hasHeldTurns: true });
			const item = claim('session');
			repository.findThreadIds.mockResolvedValue([]);
			queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
			consumer.start();
			await vi.waitFor(() => expect(repository.findThreadIds).toHaveBeenCalledOnce());

			consumer.handleQueueAvailable({ threadId: 'session' });
			await vi.waitFor(() => expect(repository.findThreadIds).toHaveBeenCalledTimes(2));
		});

		const startDispatchingMain = () => {
			placement = mock<AgentTurnPlacement>({ dispatchEnabled: true });
			placement.workersAvailable.mockResolvedValue(true);
			placement.claimQueued.mockResolvedValue(undefined);
			placement.isWorkerKind.mockImplementation(
				(kind, platform, simulation) =>
					!(kind === 'preview' && (simulation?.mode === 'test' || simulation?.testChat === true)) &&
					(kind === 'preview' ||
						kind === 'n8n_chat' ||
						(kind === 'integration' && platform === 'slack')),
			);
			consumer = new AgentMessageQueueConsumer(
				queue,
				repository,
				executions,
				streams,
				testRuns,
				users,
				mock<CredentialsService>(),
				chatExecutions,
				integrations,
				orchestrator,
				mockLogger(),
				systemAgents,
				systemAgentExecution,
				placement,
				turnQueue,
				cluster,
				gate,
			);
			queue.claimNext.mockResolvedValue(null);
			consumer.start();
		};

		it('sends no drain job for a thread whose next message only a main runs', async () => {
			repository.findNextPending.mockImplementation(async (threadId) =>
				threadId === 'chat'
					? { kind: 'n8n_chat' }
					: threadId === 'idle'
						? null
						: { kind: 'integration', platform: 'discord' },
			);
			repository.findDispatchableThreadIds.mockResolvedValue(['discord-missed', 'idle', 'chat']);
			startDispatchingMain();
			queue.onAvailable?.('discord');

			await vi.waitFor(() =>
				expect(turnQueue.enqueueDrain).toHaveBeenCalledWith('chat', TURN_PRIORITY.chat),
			);
			await vi.waitFor(() => expect(repository.findNextPending).toHaveBeenCalledWith('discord'));
			expect(turnQueue.enqueueDrain).toHaveBeenCalledTimes(1);
		});

		it('sends a drain job for a message of a chat platform that workers run', async () => {
			repository.findNextPending.mockImplementation(async (threadId) =>
				threadId.startsWith('slack')
					? { kind: 'integration', platform: 'slack' }
					: { kind: 'integration', platform: 'discord' },
			);
			repository.findDispatchableThreadIds.mockResolvedValue(['slack-missed']);
			startDispatchingMain();
			queue.onAvailable?.('slack');
			queue.onAvailable?.('discord');

			await vi.waitFor(() => {
				expect(turnQueue.enqueueDrain).toHaveBeenCalledWith('slack', TURN_PRIORITY.chat);
				expect(turnQueue.enqueueDrain).toHaveBeenCalledWith('slack-missed', TURN_PRIORITY.chat);
			});
			await vi.waitFor(() => expect(repository.findNextPending).toHaveBeenCalledWith('discord'));
			expect(turnQueue.enqueueDrain).not.toHaveBeenCalledWith('discord', expect.anything());
			expect(placement.isWorkerKind).toHaveBeenCalledWith('integration', 'slack');
		});

		it('sends a drain job for new work when workers are registered', async () => {
			repository.findNextPending.mockResolvedValue({ kind: 'preview' });
			repository.findDispatchableThreadIds.mockResolvedValue(['missed']);
			startDispatchingMain();
			queue.onAvailable?.('session');

			await vi.waitFor(() => {
				expect(turnQueue.enqueueDrain).toHaveBeenCalledWith('session', TURN_PRIORITY.chat);
				// The leader scan also sends jobs for missed notifications.
				expect(turnQueue.enqueueDrain).toHaveBeenCalledWith('missed', TURN_PRIORITY.chat);
			});
		});

		it('does not send a drain job for a preview test chat', async () => {
			repository.findNextPending.mockResolvedValue({ kind: 'preview', mode: 'test' });
			repository.findDispatchableThreadIds.mockResolvedValue([]);
			startDispatchingMain();
			queue.onAvailable?.('session');

			await vi.waitFor(() => expect(repository.findNextPending).toHaveBeenCalledWith('session'));
			expect(turnQueue.enqueueDrain).not.toHaveBeenCalled();
			expect(placement.isWorkerKind).toHaveBeenCalledWith('preview', undefined, {
				mode: 'test',
				testChat: undefined,
			});
		});

		it('does not send drain jobs when no agent worker is registered', async () => {
			queue.claimNext.mockResolvedValue(null);
			consumer.start();
			queue.onAvailable?.('session');
			await vi.waitFor(() => expect(queue.claimNext).toHaveBeenCalled());
			expect(turnQueue.enqueueDrain).not.toHaveBeenCalled();
		});

		it('runs the messages of a drain job on a worker', async () => {
			const item = claim('session');
			queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
			consumer.startOnWorker();
			await consumer.drainForJob('session');

			expect(repository.findThreadIds).not.toHaveBeenCalled();
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId);
		});

		it('puts work accepted on a worker back on the agent queue', () => {
			consumer.startOnWorker();
			queue.onAvailable?.('session');
			expect(turnQueue.enqueueDrain).toHaveBeenCalledWith('session', TURN_PRIORITY.chat);
		});

		it('runs an integration turn on a worker over a leased bridge', async () => {
			const item = claim('session', true);
			const bridge = mock<AgentChatBridge>();
			const release = vi.fn();
			const connection = mock<AgentIntegrationConfig>({
				type: 'slack',
				credentialId: 'credential',
			});
			repository.findPublishedConnection.mockResolvedValue(connection);
			integrations.leaseBridge.mockReturnValue({ bridge, release });
			queue.claimNext
				.mockImplementationOnce(async (_threadId, canConsume) => {
					expect(await canConsume(item.item, item.thread, {})).toBe(true);
					return item;
				})
				.mockResolvedValue(null);

			consumer.startOnWorker();
			await consumer.drainForJob('session');

			expect(placement.claimQueued).toHaveBeenCalledWith('integration', expect.anything(), 'slack');
			expect(integrations.leaseBridge).toHaveBeenCalledWith('agent', connection);
			expect(integrations.warmBridge).not.toHaveBeenCalled();
			await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
			expect(bridge.consumeQueuedMessage).toHaveBeenCalledWith(
				item.payload,
				item.thread.id,
				item.admission,
				expect.any(AbortSignal),
				connection,
			);
		});

		it('builds a cold send-only bridge outside the claim transaction, then claims again', async () => {
			const item = claim('session', true);
			const bridge = mock<AgentChatBridge>();
			const release = vi.fn();
			const connection = mock<AgentIntegrationConfig>({
				type: 'slack',
				credentialId: 'credential',
			});
			repository.findPublishedConnection.mockResolvedValue(connection);
			let inClaim = false;
			integrations.leaseBridge.mockReturnValueOnce(undefined).mockReturnValue({ bridge, release });
			integrations.warmBridge.mockImplementation(async () => {
				// Building calls the platform and the credential store: never while the claim holds the lock.
				expect(inClaim).toBe(false);
				return true;
			});
			const claimOnce = async (
				_threadId: string,
				canConsume: Parameters<AgentMessageQueueService['claimNext']>[1],
			) => {
				inClaim = true;
				try {
					return (await canConsume(item.item, item.thread, {})) ? item : null;
				} finally {
					inClaim = false;
				}
			};
			queue.claimNext
				.mockImplementationOnce(claimOnce)
				.mockImplementationOnce(claimOnce)
				.mockResolvedValue(null);

			consumer.startOnWorker();
			await consumer.drainForJob('session');

			expect(integrations.warmBridge).toHaveBeenCalledOnce();
			expect(integrations.warmBridge).toHaveBeenCalledWith('agent', 'project', connection);
			expect(integrations.leaseBridge).toHaveBeenCalledTimes(2);
			await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
			expect(bridge.consumeQueuedMessage).toHaveBeenCalledOnce();
		});

		it('leaves the message pending when a cold send-only bridge cannot be built', async () => {
			const item = claim('session', true);
			repository.findPublishedConnection.mockResolvedValue(
				mock<AgentIntegrationConfig>({ type: 'slack', credentialId: 'credential' }),
			);
			integrations.leaseBridge.mockReturnValue(undefined);
			integrations.warmBridge.mockResolvedValue(false);
			queue.claimNext.mockImplementation(async (_threadId, canConsume) =>
				(await canConsume(item.item, item.thread, {})) ? item : null,
			);

			consumer.startOnWorker();
			await consumer.drainForJob('session');

			expect(queue.claimNext).toHaveBeenCalledOnce();
			expect(integrations.warmBridge).toHaveBeenCalledOnce();
			expect(queue.recordFailure).not.toHaveBeenCalled();
		});

		it('ignores drain jobs after shutdown starts', async () => {
			consumer.startOnWorker();
			consumer.stop();
			await consumer.drainForJob('session');
			expect(queue.claimNext).not.toHaveBeenCalled();
		});
	});

	it('registers the claimed execution under the lock and releases it before preparation', async () => {
		const item = claim('session');
		let locked = false;
		chatExecutions.withTurnLock.mockImplementation(async (_threadId, action) => {
			locked = true;
			try {
				return await action(new AbortController().signal);
			} finally {
				locked = false;
			}
		});
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext
			.mockImplementationOnce(async () => {
				expect(locked).toBe(true);
				return item;
			})
			.mockResolvedValue(null);
		chatExecutions.register.mockImplementation(() => {
			expect(locked).toBe(true);
			expect(users.findByIdWithRole).not.toHaveBeenCalled();
		});
		users.findByIdWithRole.mockImplementation(async () => {
			expect(locked).toBe(false);
			return mock<User>({ id: 'user', disabled: false });
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(chatExecutions.register).toHaveBeenCalledOnce();
		expect(testRuns.executePreparedDraftRun).toHaveBeenCalledOnce();
		expect(queue.recordFailure).not.toHaveBeenCalled();
	});

	it('passes the chat mode of a preview message to the draft run', async () => {
		const item = claim('session');
		item.payload = { kind: 'preview', message: 'hi', resourceId: 'draft-chat:user', mode: 'test' };
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);

		expect(testRuns.executePreparedDraftRun).toHaveBeenCalledWith(
			expect.objectContaining({ chatMode: 'test' }),
		);
	});

	it('gives the credential provider and the draft run the ctx that the consumer created', async () => {
		const item = claim('session');
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);

		const [{ ctx }] = testRuns.executePreparedDraftRun.mock.calls[0];
		expect(ctx?.requester?.id).toBe('user');
		const [{ credentialProvider }] = testRuns.prepareDraftRun.mock.calls[0];
		expect(credentialProvider).toBeInstanceOf(AgentsCredentialProvider);
		expect((credentialProvider as AgentsCredentialProvider).ctx).toBe(ctx);
		// A queued run has no authenticated caller. `security` stays empty until the run has an identity.
		expect(ctx?.security).toBeUndefined();
	});

	it('gives an n8n Chat run the person who asked in the ctx', async () => {
		const item = claim('session');
		item.payload = { kind: 'n8n_chat', message: 'input', resourceId: 'n8n-chat:user' };
		item.item.payload = { kind: 'n8n_chat' };
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		orchestrator.executeForN8nChatPublished.mockImplementation(async function* () {});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);

		const [{ ctx }] = orchestrator.executeForN8nChatPublished.mock.calls[0];
		expect(ctx?.requester?.id).toBe('user');
		expect(ctx?.security).toBeUndefined();
	});

	it('runs a hidden stop report and disables tools through the report mode', async () => {
		const item = claim('session');
		item.payload = {
			kind: 'preview',
			message: 'Report the stop',
			resourceId: 'draft-chat:user',
			hidden: true,
			stopReportId: 'stop',
		};
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);

		expect(testRuns.executePreparedDraftRun).toHaveBeenCalledWith(
			expect.objectContaining({ pauseReport: true, hideUserMessageFromTranscript: true }),
		);
		expect(sender.send.mock.calls[0][0]).toMatchObject({
			type: 'execution-started',
			stopReport: true,
		});
		expect(sender.send.mock.calls[0][0]).not.toHaveProperty('message');
	});

	it('accepts Stop while the thread owner is loading', async () => {
		const item = claim('session');
		const owner = createDeferredPromise<User>();
		users.findByIdWithRole.mockReturnValue(owner.promise);
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		consumer.start();
		try {
			await vi.waitFor(() => expect(users.findByIdWithRole).toHaveBeenCalledOnce());
			const controller = chatExecutions.register.mock.calls[0][1];
			controller.abort(new DOMException('Response stopped', 'AbortError'));
		} finally {
			owner.resolve(mock<User>({ id: 'user', disabled: false }));
		}
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(testRuns.prepareDraftRun).not.toHaveBeenCalled();
		expect(testRuns.executePreparedDraftRun).not.toHaveBeenCalled();
		expect(queue.recordFailure).toHaveBeenCalledWith(
			item,
			expect.objectContaining({ name: 'AbortError' }),
			expect.objectContaining({ aborted: true }),
		);
		expect(sender.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
	});

	it('finalizes a claimed execution when the startup lock is lost', async () => {
		const item = claim('session');
		const lease = new AbortController();
		chatExecutions.withTurnLock.mockImplementation(
			async (_threadId, action) => await action(lease.signal),
		);
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext
			.mockImplementationOnce(async () => {
				lease.abort();
				return item;
			})
			.mockResolvedValue(null);
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(chatExecutions.register).not.toHaveBeenCalled();
		expect(testRuns.executePreparedDraftRun).not.toHaveBeenCalled();
		expect(queue.recordFailure).toHaveBeenCalledWith(
			item,
			expect.objectContaining({ message: 'Agent execution startup lock was lost' }),
			undefined,
		);
		expect(sender.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
	});

	it('keeps ownership loss separate from a user Stop', async () => {
		const item = claim('session');
		const lease = new AbortController();
		const failure = new DOMException('Execution ownership lost', 'AbortError');
		executions.getAbortSignal.mockReturnValue(lease.signal);
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		testRuns.executePreparedDraftRun.mockImplementation(async () => {
			lease.abort(failure);
			throw failure;
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		const userSignal = chatExecutions.register.mock.calls[0][1].signal;
		expect(userSignal.aborted).toBe(false);
		expect(queue.recordFailure).toHaveBeenCalledWith(item, failure, undefined);
		expect(sender.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
	});
	it('runs independent sessions without waiting and reuses each claimed execution', async () => {
		const first = claim('first');
		first.payload.message = 'edited first message';
		first.recording.userMessage = first.payload.message;
		const second = claim('second');
		const waiting = createDeferredPromise();
		repository.findThreadIds.mockResolvedValue(['first', 'second']);
		queue.claimNext
			.mockResolvedValueOnce(first)
			.mockResolvedValueOnce(second)
			.mockResolvedValue(null);
		testRuns.executePreparedDraftRun.mockImplementation(async (input) => {
			if (input.sessionId === 'first') await waiting.promise;
			return {
				status: 'completed',
				response: '',
				executionId: input.admittedExecution!.executionId,
			};
		});
		consumer.start();
		try {
			await vi.waitFor(() =>
				expect(queue.settle).toHaveBeenCalledWith('second', second.admission.executionId),
			);
			expect(queue.settle).not.toHaveBeenCalledWith('first', first.admission.executionId);
			expect(users.findByIdWithRole).toHaveBeenCalledWith(first.thread.ownerId);
			expect(chatExecutions.register).toHaveBeenCalledWith(
				expect.objectContaining({ userId: first.thread.ownerId, threadId: 'first' }),
				expect.any(AbortController),
			);
			expect(sender.send).toHaveBeenCalledWith({
				type: 'execution-started',
				inputMessageIds: ['message-1'],
				executionId: first.admission.executionId,
				sessionId: 'first',
				message: 'edited first message',
			});
			expect(testRuns.prepareDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({
					newSession: false,
					user: expect.objectContaining({ id: 'user' }),
				}),
			);
			expect(testRuns.executePreparedDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({
					sessionId: 'first',
					sessionMode: 'existing',
					source: 'chat',
					admittedExecution: first.admission,
				}),
			);
		} finally {
			waiting.resolve();
		}
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('first', first.admission.executionId),
		);
	});

	it('forwards a budget notice from the preview run to the stream', async () => {
		const item = claim('session');
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		testRuns.executePreparedDraftRun.mockImplementation(async (input) => {
			input.onBudgetNotice?.({ code: 'budget.alert' });
			return {
				status: 'completed',
				response: '',
				executionId: input.admittedExecution!.executionId,
			};
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(sender.send).toHaveBeenCalledWith({ type: 'budget-notice', code: 'budget.alert' });
	});

	it('forwards a failed guardrail review request from the preview run to the stream', async () => {
		const item = claim('session');
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		testRuns.executePreparedDraftRun.mockImplementation(async (input) => {
			input.onGuardrailNotice?.({ code: 'guardrail.keywords.g1', reason: 'workflow_unavailable' });
			return {
				status: 'completed',
				response: '',
				executionId: input.admittedExecution!.executionId,
			};
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(sender.send).toHaveBeenCalledWith({
			type: 'guardrail-notice',
			code: 'guardrail.keywords.g1',
			outcome: 'approval-failed',
			reason: 'workflow_unavailable',
		});
	});

	it('runs n8n Chat messages against the published agent on the claimed execution', async () => {
		const item = claim('session');
		item.payload = { kind: 'n8n_chat', message: 'input', resourceId: 'n8n-chat:user' };
		item.item.payload = { kind: 'n8n_chat' };
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		orchestrator.executeForN8nChatPublished.mockImplementation(async function* () {
			yield { type: 'text-delta', id: 'text', delta: 'hi' };
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(chatExecutions.register).toHaveBeenCalledWith(
			expect.objectContaining({ userId: 'user', surface: 'n8n-chat' }),
			expect.any(AbortController),
		);
		expect(orchestrator.executeForN8nChatPublished).toHaveBeenCalledWith(
			expect.objectContaining({
				user: expect.objectContaining({ id: 'user' }),
				memory: { threadId: 'session', resourceId: 'n8n-chat:user' },
				sessionMode: 'existing',
				admittedExecution: item.admission,
			}),
		);
		expect(testRuns.prepareDraftRun).not.toHaveBeenCalled();
		expect(sender.send).toHaveBeenCalledWith({
			type: 'done',
			sessionId: 'session',
			executionId: item.admission.executionId,
		});
		expect(queue.recordFailure).not.toHaveBeenCalled();
	});

	it('runs a hidden n8n Chat stop report as a pause report', async () => {
		const item = claim('session');
		item.payload = {
			kind: 'n8n_chat',
			message: 'stop',
			resourceId: 'n8n-chat:user',
			hidden: true,
			stopReportId: 'stop-1',
		};
		item.item.payload = { kind: 'n8n_chat' };
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		orchestrator.executeForN8nChatPublished.mockImplementation(async function* () {});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(orchestrator.executeForN8nChatPublished).toHaveBeenCalledWith(
			expect.objectContaining({ pauseReport: true, hideUserMessageFromTranscript: true }),
		);
	});

	it('does not finish an n8n Chat turn that suspended for HITL', async () => {
		const item = claim('session');
		item.payload = { kind: 'n8n_chat', message: 'input', resourceId: 'n8n-chat:user' };
		item.item.payload = { kind: 'n8n_chat' };
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		orchestrator.executeForN8nChatPublished.mockImplementation(async function* () {
			yield {
				type: 'tool-call-suspended',
				toolCallId: 'call-1',
				toolName: 'agent_builder_ask_questions',
				runId: 'run-1',
				suspendPayload: { type: 'questions', questions: [] },
			};
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(sender.send).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'tool-call-suspended' }),
		);
		expect(sender.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
	});

	it('maps an n8n Chat stream failure to its errorCode via toChatErrorEvent', async () => {
		const thrown = new AgentN8nChatUnavailableError();
		const item = claim('session');
		item.payload = { kind: 'n8n_chat', message: 'input', resourceId: 'n8n-chat:user' };
		item.item.payload = { kind: 'n8n_chat' };
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		// eslint-disable-next-line require-yield
		orchestrator.executeForN8nChatPublished.mockImplementation(async function* () {
			throw thrown;
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(queue.recordFailure).toHaveBeenCalledWith(item, thrown, undefined);
		expect(sender.send).toHaveBeenCalledWith({
			type: 'error',
			message: thrown.message,
			errorCode: 'agent_unavailable',
		});
	});

	it('tells the n8n Chat user that this process interrupted the turn', async () => {
		const interrupted = new AgentExecutionInterruptedError(
			'Agent execution stopped because n8n shut down',
		);
		const execution = new AbortController();
		executions.getAbortSignal.mockReturnValue(execution.signal);
		const item = claim('session');
		item.payload = { kind: 'n8n_chat', message: 'input', resourceId: 'n8n-chat:user' };
		item.item.payload = { kind: 'n8n_chat' };
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		// The runtime throws its own abort error, without the reason for the stop.
		const runtimeAbort = new DOMException('This operation was aborted', 'AbortError');
		// eslint-disable-next-line require-yield
		orchestrator.executeForN8nChatPublished.mockImplementation(async function* () {
			execution.abort(interrupted);
			throw runtimeAbort;
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(queue.recordFailure).toHaveBeenCalledWith(item, runtimeAbort, undefined);
		expect(sender.send).toHaveBeenCalledWith({ type: 'error', message: INTERRUPTED_REPLY_TEXT });
		expect(sender.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
	});

	it.each([
		'missing owner',
		'deleted owner',
		'disabled owner',
		'revoked access',
		'invalid draft',
	] as const)('records %s on the claimed execution and releases the item', async (failure) => {
		const item = claim('session');
		switch (failure) {
			case 'missing owner':
				item.thread.ownerId = null;
				break;
			case 'deleted owner':
				users.findByIdWithRole.mockResolvedValue(null);
				break;
			case 'disabled owner':
				users.findByIdWithRole.mockResolvedValue(mock<User>({ id: 'user', disabled: true }));
				break;
			case 'revoked access':
				vi.mocked(userHasScopes).mockResolvedValue(false);
				break;
			case 'invalid draft':
				testRuns.prepareDraftRun.mockResolvedValue({
					status: 'agent_misconfigured',
					missing: ['model'],
				});
				break;
		}
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(queue.recordFailure).toHaveBeenCalledWith(
			item,
			expect.objectContaining({
				message:
					failure === 'invalid draft'
						? 'This agent is not ready to run yet.'
						: 'You can no longer execute this agent',
			}),
			failure === 'invalid draft' ? expect.any(AbortSignal) : undefined,
		);
		expect(testRuns.executePreparedDraftRun).not.toHaveBeenCalled();
		if (failure !== 'invalid draft') {
			expect(testRuns.prepareDraftRun).not.toHaveBeenCalled();
		}
		if (failure === 'missing owner') {
			expect(users.findByIdWithRole).not.toHaveBeenCalled();
			expect(chatExecutions.register).not.toHaveBeenCalled();
		} else {
			expect(chatExecutions.register).toHaveBeenCalledOnce();
		}
		expect(chatExecutions.settle).toHaveBeenCalledWith(
			item.admission.executionId,
			expect.any(Function),
		);
		expect(sender.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
	});

	it('ends delivery without an error when Stop follows queue acceptance', async () => {
		const item = claim('session');
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
		chatExecutions.register.mockImplementation((_context, controller) => {
			controller.abort(new DOMException('Response stopped', 'AbortError'));
		});
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(queue.recordFailure).toHaveBeenCalledWith(
			item,
			expect.objectContaining({ name: 'AbortError' }),
			expect.objectContaining({ aborted: true }),
		);
		expect(testRuns.executePreparedDraftRun).not.toHaveBeenCalled();
		expect(sender.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
		expect(sender.send).toHaveBeenNthCalledWith(1, {
			type: 'execution-started',
			inputMessageIds: item.admission.inputMessageIds,
			executionId: item.admission.executionId,
			sessionId: item.thread.id,
			message: item.payload.message,
		});
		expect(sender.send).toHaveBeenCalledWith({
			type: 'done',
			sessionId: 'session',
			executionId: item.admission.executionId,
		});
		expect(sender.close).toHaveBeenCalledOnce();
	});

	it('leaves integration work pending until its bridge is available and stops admission during shutdown', async () => {
		const item = claim('session', true);
		const checked = createDeferredPromise();
		const resume = createDeferredPromise();
		const release = vi.fn();
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext.mockImplementationOnce(async (_threadId, canConsume) => {
			item.item.message.origin = null;
			await expect(canConsume(item.item, item.thread, {})).rejects.toThrow(
				'Queued integration input has no source',
			);
			expect(repository.findPublishedConnection).not.toHaveBeenCalled();
			item.item.message.origin = { source: 'slack' };
			expect(await canConsume(item.item, item.thread, {})).toBe(false);
			integrations.leaseBridge.mockReturnValue({ bridge: mock<AgentChatBridge>(), release });
			expect(await canConsume(item.item, item.thread, {})).toBe(true);
			expect(integrations.leaseBridge).toHaveBeenCalledWith(
				'agent',
				expect.objectContaining({ type: 'slack', credentialId: 'credential' }),
			);
			checked.resolve();
			await resume.promise;
			expect(await canConsume(item.item, item.thread, {})).toBe(false);
			return null;
		});
		repository.findPublishedConnection.mockResolvedValue(
			mock<AgentIntegrationConfig>({ type: 'slack', credentialId: 'credential' }),
		);
		consumer.start();
		await checked.promise;
		consumer.stop();
		resume.resolve();
		await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
		expect(queue.recordFailure).not.toHaveBeenCalled();
	});

	it.each(['accepted', 'claim fails'] as const)(
		'releases the reserved bridge after the message is %s during handover',
		async (outcome) => {
			const item = claim('session', true);
			const bridge = mock<AgentChatBridge>();
			const release = vi.fn();
			const running = createDeferredPromise();
			repository.findThreadIds.mockResolvedValue(['session']);
			repository.findPublishedConnection.mockResolvedValue(
				mock<AgentIntegrationConfig>({ type: 'slack', credentialId: 'credential' }),
			);
			integrations.leaseBridge.mockReturnValue({ bridge, release });
			bridge.consumeQueuedMessage.mockReturnValue(running.promise);
			queue.claimNext
				.mockImplementationOnce(async (_threadId, canConsume) => {
					expect(await canConsume(item.item, item.thread, {})).toBe(true);
					// Teardown now refuses new consumers. The admitted consumer keeps its bridge.
					integrations.leaseBridge.mockReturnValue(undefined);
					if (outcome === 'claim fails') throw new Error('Commit failed');
					return item;
				})
				.mockResolvedValue(null);
			consumer.start();
			try {
				if (outcome === 'accepted') {
					await vi.waitFor(() =>
						expect(bridge.consumeQueuedMessage).toHaveBeenCalledWith(
							item.payload,
							item.thread.id,
							item.admission,
							expect.any(AbortSignal),
							expect.objectContaining({ credentialId: 'credential' }),
						),
					);
					expect(release).not.toHaveBeenCalled();
					expect(repository.findPublishedConnection).toHaveBeenCalledWith(
						'agent',
						'project',
						'slack',
						'credential',
					);
				}
			} finally {
				running.resolve();
			}
			await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
			expect(queue.recordFailure).not.toHaveBeenCalled();
			if (outcome === 'claim fails') expect(bridge.consumeQueuedMessage).not.toHaveBeenCalled();
			else expect(queue.settle).toHaveBeenCalledWith(item.thread.id, item.admission.executionId);
		},
	);

	it('records a removed integration as a failure instead of leaving it pending', async () => {
		const item = claim('session', true);
		repository.findThreadIds.mockResolvedValue(['session']);
		queue.claimNext
			.mockImplementationOnce(async (_threadId, canConsume) => {
				expect(await canConsume(item.item, item.thread, {})).toBe(true);
				return item;
			})
			.mockResolvedValue(null);
		consumer.start();
		await vi.waitFor(() =>
			expect(queue.settle).toHaveBeenCalledWith('session', item.admission.executionId),
		);
		expect(queue.recordFailure).toHaveBeenCalledWith(
			item,
			expect.objectContaining({ message: 'The message integration is no longer configured' }),
			undefined,
		);
	});
	describe('system agents', () => {
		function registerSystemAgent(authorized = true) {
			const provider = {
				agentId: 'agent',
				name: 'System Agent',
				visibility: 'internal',
				authorizeUser: vi.fn(async () => true),
				authorize: vi.fn(async () => authorized),
				prepareTurn: vi.fn(),
			} satisfies SystemAgentProvider;
			systemAgents.register(provider);
			return provider;
		}

		function systemClaim(threadId: string): ClaimedAgentMessage {
			const item = claim(threadId);
			return {
				...item,
				payload: { kind: 'system', message: 'input', resourceId: 'system-chat:user' },
				item: mock<AgentMessageQueue>({ ...item.item, payload: { kind: 'system' } }),
			};
		}

		async function consumeOne(item: ClaimedAgentMessage) {
			repository.findThreadIds.mockResolvedValue([item.thread.id]);
			queue.claimNext.mockResolvedValueOnce(item).mockResolvedValue(null);
			consumer.start();
			await vi.waitFor(() =>
				expect(queue.settle).toHaveBeenCalledWith(item.thread.id, item.admission.executionId),
			);
		}

		it('runs an internal system agent after the floor and provider checks', async () => {
			const provider = registerSystemAgent();
			const item = systemClaim('session');
			systemAgentExecution.consume.mockImplementation(async (_claim, _user, _signal, send) => {
				send({ type: 'done', sessionId: 'session', executionId: item.admission.executionId });
			});

			await consumeOne(item);

			expect(systemAgentExecution.consume).toHaveBeenCalledWith(
				item,
				expect.objectContaining({ id: 'user' }),
				expect.any(AbortSignal),
				sender.send,
			);
			expect(chatExecutions.register).toHaveBeenCalledWith(
				expect.objectContaining({ userId: 'user', surface: 'system' }),
				expect.any(AbortController),
			);
			// The runtime floor (`project:read`) and the provider decide access,
			// not the project `agent:execute` scope.
			expect(userHasScopes).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'user' }),
				['project:read'],
				false,
				{ projectId: 'project' },
			);
			expect(userHasScopes).not.toHaveBeenCalledWith(
				expect.anything(),
				['agent:execute'],
				expect.anything(),
				expect.anything(),
			);
			expect(provider.authorize).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'user' }),
				'project',
			);
			expect(testRuns.prepareDraftRun).not.toHaveBeenCalled();
			expect(chatExecutions.register).toHaveBeenCalledWith(
				expect.objectContaining({ userId: 'user', threadId: 'session' }),
				expect.any(AbortController),
			);
			expect(sender.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
			expect(queue.recordFailure).not.toHaveBeenCalled();
		});

		/** A refused system turn fails the item, streams an error and never runs. */
		function expectRefused(item: ReturnType<typeof systemClaim>) {
			expect(queue.recordFailure).toHaveBeenCalledWith(
				item,
				expect.objectContaining({ message: 'You can no longer execute this agent' }),
				undefined,
			);
			// The claim registers the stop target before the owner check runs.
			expect(chatExecutions.register).toHaveBeenCalledOnce();
			expect(chatExecutions.register).toHaveBeenCalledWith(
				expect.objectContaining({ surface: 'system' }),
				expect.any(AbortController),
			);
			expect(systemAgentExecution.consume).not.toHaveBeenCalled();
			expect(sender.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
		}

		it('records a failure when the provider no longer authorizes the owner', async () => {
			registerSystemAgent(false);
			const item = systemClaim('session');

			await consumeOne(item);

			expectRefused(item);
		});

		it('records a failure when the owner can no longer read the working project', async () => {
			const provider = registerSystemAgent();
			vi.mocked(userHasScopes).mockResolvedValue(false);
			const item = systemClaim('session');

			await consumeOne(item);

			expectRefused(item);
			expect(provider.authorize).not.toHaveBeenCalled();
		});

		it('records a failure for a system message without a registered provider', async () => {
			const item = systemClaim('session');

			await consumeOne(item);

			expectRefused(item);
		});

		it('keeps the agent:execute check for Preview messages of a system agent id', async () => {
			registerSystemAgent();
			const item = claim('session');

			await consumeOne(item);

			expect(userHasScopes).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'user' }),
				['agent:execute'],
				false,
				{ projectId: 'project' },
			);
			expect(systemAgentExecution.consume).not.toHaveBeenCalled();
			expect(testRuns.prepareDraftRun).toHaveBeenCalled();
		});
	});
});
