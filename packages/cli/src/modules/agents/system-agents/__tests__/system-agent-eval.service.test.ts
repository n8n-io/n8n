import type { User } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentExecutionOrchestratorService } from '../../agent-execution-orchestrator.service';
import type { AgentExecutionThread } from '../../entities/agent-execution-thread.entity';
import type { N8nMemory, N8nMemoryImpl } from '../../integrations/n8n-memory';
import { SystemAgentEvalService } from '../system-agent-eval.service';
import type { SystemAgentExecutionService } from '../system-agent-execution.service';

const AGENT_ID = 'assistant';
const THREAD_ID = 'thread-1';
const PROJECT_ID = 'project-1';

describe('SystemAgentEvalService', () => {
	const user = mock<User>({ id: 'user-1' });

	function setup() {
		const systemAgents = mock<SystemAgentExecutionService>();
		const thread = mock<AgentExecutionThread>({ id: THREAD_ID, projectId: PROJECT_ID });
		systemAgents.createThread.mockResolvedValue(thread);
		systemAgents.getUsableThread.mockResolvedValue(thread);
		systemAgents.resourceIdFor.mockReturnValue('system-chat:user-1');
		const impl = mock<N8nMemoryImpl>();
		const n8nMemory = mock<N8nMemory>();
		n8nMemory.getImplementation.mockReturnValue(impl);
		const orchestrator = mock<AgentExecutionOrchestratorService>();
		const service = new SystemAgentEvalService(systemAgents, n8nMemory, orchestrator);
		return { service, systemAgents, n8nMemory, impl, orchestrator };
	}

	describe('threads', () => {
		it('creates a thread and returns only its id and project', async () => {
			const { service, systemAgents } = setup();

			const result = await service.createThread({
				agentId: AGENT_ID,
				user,
				projectId: PROJECT_ID,
				threadId: THREAD_ID,
			});

			expect(result).toEqual({ id: THREAD_ID, projectId: PROJECT_ID });
			expect(systemAgents.createThread).toHaveBeenCalledWith({
				agentId: AGENT_ID,
				user,
				projectId: PROJECT_ID,
				threadId: THREAD_ID,
			});
		});

		it('deletes the thread through the access-checked runtime operation', async () => {
			const { service, systemAgents } = setup();

			await service.deleteThread(AGENT_ID, user, THREAD_ID);

			expect(systemAgents.deleteThread).toHaveBeenCalledWith(AGENT_ID, user, THREAD_ID);
		});

		it('returns the id and project of a thread that the user can use', async () => {
			const { service, systemAgents } = setup();

			await expect(service.getUsableThread(AGENT_ID, user, THREAD_ID)).resolves.toEqual({
				id: THREAD_ID,
				projectId: PROJECT_ID,
			});
			expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, THREAD_ID);
		});

		it('rejects a thread that the user cannot use', async () => {
			const { service, systemAgents } = setup();
			systemAgents.getUsableThread.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(service.getUsableThread(AGENT_ID, user, THREAD_ID)).rejects.toThrow(
				NotFoundError,
			);
		});
	});

	describe('delegated sessions', () => {
		it('returns each delegated session with the history of its child thread', async () => {
			const { service, systemAgents, orchestrator } = setup();
			systemAgents.getDelegatedSessions.mockResolvedValue([
				{ id: 'child-1', agentId: AGENT_ID, projectId: PROJECT_ID, parentThreadId: THREAD_ID },
			]);
			const messages = [{ id: 'm1', role: 'assistant' as const, content: [] }];
			orchestrator.getConversationHistory.mockResolvedValue({
				messages,
				activeExecutionId: 'exec-2',
			});

			await expect(service.getDelegatedSessions(AGENT_ID, user, THREAD_ID)).resolves.toEqual([
				{
					threadId: 'child-1',
					agentId: AGENT_ID,
					parentThreadId: THREAD_ID,
					messages,
					activeExecutionId: 'exec-2',
				},
			]);
			expect(systemAgents.getDelegatedSessions).toHaveBeenCalledWith(AGENT_ID, user, THREAD_ID);
			expect(orchestrator.getConversationHistory).toHaveBeenCalledWith({
				threadId: 'child-1',
				projectId: PROJECT_ID,
				agentId: AGENT_ID,
				userId: 'user-1',
			});
		});

		it('leaves out a child thread whose history the user cannot read', async () => {
			const { service, systemAgents, orchestrator } = setup();
			systemAgents.getDelegatedSessions.mockResolvedValue([
				{ id: 'child-1', agentId: AGENT_ID, projectId: PROJECT_ID, parentThreadId: THREAD_ID },
			]);
			orchestrator.getConversationHistory.mockResolvedValue(null);

			await expect(service.getDelegatedSessions(AGENT_ID, user, THREAD_ID)).resolves.toEqual([]);
		});
	});

	describe('memory read', () => {
		it('returns the active observations and the cursor of a usable thread', async () => {
			const { service, systemAgents, n8nMemory, impl } = setup();
			const at = new Date('2026-12-14T10:00:00.000Z');
			impl.getActiveObservationLog.mockResolvedValue([
				mock({ marker: 'critical', text: 'Threshold is 4700', tokenCount: 5 }),
			]);
			impl.getCursor.mockResolvedValue(mock({ lastObservedMessageId: 'm9', lastObservedAt: at }));

			await expect(service.getThreadMemory(AGENT_ID, user, THREAD_ID)).resolves.toEqual({
				observations: [{ marker: 'critical', text: 'Threshold is 4700', tokenCount: 5 }],
				cursor: { lastObservedMessageId: 'm9', lastObservedAt: at.toISOString() },
			});
			expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, THREAD_ID);
			expect(n8nMemory.getImplementation).toHaveBeenCalledWith(AGENT_ID);
			expect(impl.getActiveObservationLog).toHaveBeenCalledWith({ observationScopeId: THREAD_ID });
			expect(impl.getCursor).toHaveBeenCalledWith(THREAD_ID);
		});

		it('returns no cursor for a thread that has not compacted', async () => {
			const { service, impl } = setup();
			impl.getActiveObservationLog.mockResolvedValue([]);
			impl.getCursor.mockResolvedValue(null);

			await expect(service.getThreadMemory(AGENT_ID, user, THREAD_ID)).resolves.toEqual({
				observations: [],
				cursor: null,
			});
		});

		it('reads no memory of a thread that the user cannot use', async () => {
			const { service, systemAgents, impl } = setup();
			systemAgents.getUsableThread.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(service.getThreadMemory(AGENT_ID, user, THREAD_ID)).rejects.toThrow(
				NotFoundError,
			);
			expect(impl.getActiveObservationLog).not.toHaveBeenCalled();
		});
	});

	describe('memory writes', () => {
		it('creates the memory row of the thread in the system chat resource of the user', async () => {
			const { service, systemAgents, n8nMemory, impl } = setup();

			await service.ensureMemoryThread(AGENT_ID, user, THREAD_ID);

			expect(n8nMemory.getImplementation).toHaveBeenCalledWith(AGENT_ID);
			expect(systemAgents.resourceIdFor).toHaveBeenCalledWith(user);
			expect(impl.saveThread).toHaveBeenCalledWith({
				id: THREAD_ID,
				resourceId: 'system-chat:user-1',
			});
		});

		it('writes the messages in the system chat resource of the user', async () => {
			const { service, n8nMemory, impl } = setup();
			const messages = [
				{
					id: 'msg-1',
					createdAt: new Date('2026-01-01T00:00:00.000Z'),
					role: 'user' as const,
					content: [{ type: 'text' as const, text: 'Hi' }],
				},
			];

			await service.saveMessages(AGENT_ID, user, THREAD_ID, messages);

			expect(n8nMemory.getImplementation).toHaveBeenCalledWith(AGENT_ID);
			expect(impl.saveMessages).toHaveBeenCalledWith({
				threadId: THREAD_ID,
				resourceId: 'system-chat:user-1',
				messages,
			});
		});
	});
});
