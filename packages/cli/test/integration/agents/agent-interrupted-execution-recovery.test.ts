import { Publisher } from '@n8n/backend-services';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { ProjectRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { randomUUID } from 'node:crypto';

import { createAgent } from '@test-integration/db/agents';

import { AgentChatExecutionService } from '@/modules/agents/agent-chat-execution.service';
import { AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS } from '@/modules/agents/agent-execution-liveness';
import { AgentExecutionUpdateBroadcaster } from '@/modules/agents/agent-execution-update-broadcaster';
import { AgentInterruptedExecutionSweeper } from '@/modules/agents/agent-interrupted-execution-sweeper';
import { AgentMessageSteeringService } from '@/modules/agents/agent-message-steering.service';
import { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import { INTERRUPTED_EXECUTION_ERROR } from '@/modules/agents/agent-execution.service';
import { SystemAgentExecutionService } from '@/modules/agents/system-agents/system-agent-execution.service';
import { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import type { AgentChatSurface } from '@/modules/agents/utils/agent-thread-access';

import { createOwner } from '../shared/db/users';

const SYSTEM_AGENT_ID = 'test-recovery-system-agent';

/**
 * A row that a dead process left as `running`. No run in this process owns it.
 */
interface AbandonedRun {
	agentId: string;
	threadId: string;
	executionId: string;
	projectId: string;
	surface: AgentChatSurface;
}

describe('Agent executions that a restart interrupted', () => {
	let owner: User;
	let projectId: string;
	let executions: AgentExecutionRepository;

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		await Container.get(SystemAgentRegistrationService).register({
			agentId: SYSTEM_AGENT_ID,
			name: 'Recovery System Agent',
			visibility: 'user',
			authorizeUser: async () => true,
			authorize: async () => true,
			prepareTurn: async () => {
				throw new Error('The tests do not start turns');
			},
		});
		owner = await createOwner();
		projectId = (await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(owner.id))
			.id;
		executions = Container.get(AgentExecutionRepository);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		useMultiMain(false);
	});

	function useMultiMain(enabled: boolean) {
		const instanceSettings = Container.get(InstanceSettings);
		instanceSettings.setMultiMainEnabled(enabled);
		instanceSettings.setMultiMainLicensed(enabled);
		Container.get(GlobalConfig).executions.mode = enabled ? 'queue' : 'regular';
	}

	function secondsAgo(seconds: number): Date {
		return new Date(Date.now() - seconds * 1000);
	}

	async function setUpdatedAt(executionId: string, updatedAt: Date) {
		await executions.update(executionId, { updatedAt });
	}

	async function statusOf(executionId: string) {
		return (await executions.findOneByOrFail({ id: executionId })).status;
	}

	async function abandonedPreviewRun(updatedAt: Date): Promise<AbandonedRun> {
		const agentId = randomUUID();
		await createAgent({
			id: agentId,
			name: 'Agent',
			projectId,
			integrations: [],
			tools: {},
			skills: {},
		});
		const threadId = randomUUID();
		await Container.get(AgentExecutionThreadRepository).save({
			id: threadId,
			agentId,
			agentName: 'Agent',
			projectId,
			ownerId: owner.id,
			accessScope: 'user',
			sessionNumber: 1,
		});
		return await abandonedRun({ agentId, threadId, projectId, surface: 'preview' }, updatedAt);
	}

	async function abandonedSystemRun(updatedAt: Date): Promise<AbandonedRun> {
		const thread = await Container.get(SystemAgentExecutionService).createThread({
			agentId: SYSTEM_AGENT_ID,
			user: owner,
			projectId,
		});
		return await abandonedRun(
			{
				agentId: SYSTEM_AGENT_ID,
				threadId: thread.id,
				projectId: thread.projectId,
				surface: 'system',
			},
			updatedAt,
		);
	}

	async function abandonedRun(
		run: Omit<AbandonedRun, 'executionId'>,
		updatedAt: Date,
	): Promise<AbandonedRun> {
		const executionId = randomUUID();
		await executions.save({
			id: executionId,
			threadId: run.threadId,
			source: 'chat',
			status: 'running',
			startedAt: secondsAgo(600),
			acceptsSteering: true,
		});
		await setUpdatedAt(executionId, updatedAt);
		return { ...run, executionId };
	}

	async function requestCancel(run: AbandonedRun) {
		return await Container.get(AgentChatExecutionService).requestCancel({
			projectId: run.projectId,
			agentId: run.agentId,
			threadId: run.threadId,
			executionId: run.executionId,
			userId: owner.id,
			surface: run.surface,
			scope: 'foreground',
		});
	}

	describe('closing steering', () => {
		it('keeps the liveness time of the execution', async () => {
			const run = await abandonedPreviewRun(secondsAgo(600));
			const before = (await executions.findOneByOrFail({ id: run.executionId })).updatedAt;

			await Container.get(AgentMessageSteeringService).close(run.threadId, run.executionId);

			const after = await executions.findOneByOrFail({ id: run.executionId });
			expect(after.acceptsSteering).toBe(false);
			expect(after.updatedAt.getTime()).toBe(before.getTime());
		});
	});

	describe('in a single process', () => {
		it('finalizes a running execution from before the process started on the startup sweep', async () => {
			vi.spyOn(process, 'uptime').mockReturnValue(10);
			const run = await abandonedPreviewRun(secondsAgo(30));

			await Container.get(AgentInterruptedExecutionSweeper).sweep();

			await vi.waitFor(async () => {
				const execution = await executions.findOneByOrFail({ id: run.executionId });
				expect(execution.status).toBe('interrupted');
				expect(execution.error).toBe(INTERRUPTED_EXECUTION_ERROR);
			});
		});

		it.each(['preview', 'system'] as const)(
			'stops a %s execution without a local run at once',
			async (surface) => {
				const run =
					surface === 'system'
						? await abandonedSystemRun(secondsAgo(5))
						: await abandonedPreviewRun(secondsAgo(5));
				const notify = vi.spyOn(Container.get(AgentExecutionUpdateBroadcaster), 'notify');

				expect(await requestCancel(run)).toBe(true);

				const execution = await executions.findOneByOrFail({ id: run.executionId });
				expect(execution.status).toBe('cancelled');
				expect(execution.error).toBeNull();
				await vi.waitFor(() =>
					expect(notify).toHaveBeenCalledWith(
						expect.objectContaining({ threadId: run.threadId, executionId: run.executionId }),
					),
				);
			},
		);
	});

	describe('with more than one process', () => {
		beforeEach(() => {
			useMultiMain(true);
		});

		it('relays the stop of a fresh execution and reports it as a requested cancel', async () => {
			const publish = vi
				.spyOn(Container.get(Publisher), 'publishCommand')
				.mockResolvedValue(undefined);
			const run = await abandonedPreviewRun(secondsAgo(5));

			expect(await requestCancel(run)).toBe(true);

			expect(publish).toHaveBeenCalledWith(
				expect.objectContaining({ command: 'cancel-agent-chat-foreground' }),
			);
			expect(await statusOf(run.executionId)).toBe('running');
		});

		it('stops an execution that missed its heartbeats', async () => {
			vi.spyOn(Container.get(Publisher), 'publishCommand').mockResolvedValue(undefined);
			const run = await abandonedPreviewRun(
				new Date(Date.now() - 4 * AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS),
			);

			expect(await requestCancel(run)).toBe(true);

			expect(await statusOf(run.executionId)).toBe('cancelled');
		});

		it('sweeps only executions that missed more than three heartbeats', async () => {
			vi.spyOn(process, 'uptime').mockReturnValue(10);
			const missedTwo = await abandonedPreviewRun(
				new Date(Date.now() - 2 * AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS),
			);
			const missedMore = await abandonedPreviewRun(
				new Date(Date.now() - 3.5 * AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS),
			);

			await Container.get(AgentInterruptedExecutionSweeper).sweep();

			expect(await statusOf(missedTwo.executionId)).toBe('running');
			await vi.waitFor(async () => {
				expect(await statusOf(missedMore.executionId)).toBe('interrupted');
			});
			expect(await statusOf(missedTwo.executionId)).toBe('running');
		});
	});
});
