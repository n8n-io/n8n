import type { AuthenticatedRequest, User } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import type { AgentSessionStopService } from '../agent-session-stop.service';
import type { AgentExecutionService } from '../agent-execution.service';
import type { AgentMemoryTraceService } from '../agent-memory-trace.service';
import type { AgentSessionLangSmithExportService } from '../agent-session-langsmith-export.service';
import { AgentThreadsController } from '../agent-threads.controller';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentExecution } from '../entities/agent-execution.entity';
import {
	getControllerMetadata,
	expectProjectScopedAgentRoutes,
	getRoutesByHandlerName,
} from './test-utils/controller-route-metadata';
import type { AgentRepository } from '../repositories/agent.repository';

function projectAgents() {
	const repository = mock<AgentRepository>();
	repository.existsByIdAndProjectId.mockImplementation(
		async (id, projectId) => id === 'agent-1' && projectId === 'project-1',
	);
	return repository;
}

describe('AgentThreadsController route access scopes', () => {
	expectProjectScopedAgentRoutes(AgentThreadsController);

	const routes = getRoutesByHandlerName(AgentThreadsController);

	it('uses the project agents collection route', () => {
		const metadata = getControllerMetadata(AgentThreadsController);

		expect(metadata.basePath).toBe('/projects/:projectId/agents/v2');
	});

	it.each([
		['listThreads', 'get', '/:agentId/threads'],
		['getThread', 'get', '/:agentId/threads/:threadId'],
		['resumeTaskApproval', 'post', '/:agentId/threads/:threadId/approval'],
		['exportThreadToLangSmith', 'post', '/:agentId/threads/:threadId/langsmith-export'],
		['stopSession', 'post', '/:agentId/threads/:threadId/stop'],
		['deleteThread', 'delete', '/:agentId/threads/:threadId'],
	])('%s uses %s %s', (handlerName, method, path) => {
		expect(routes.get(handlerName)).toMatchObject({ method, path });
	});

	it.each([
		['listThreads', 'agent:read'],
		['getThread', 'agent:read'],
		['resumeTaskApproval', 'agent:execute'],
		['exportThreadToLangSmith', 'agent:read'],
		['stopSession', 'agent:execute'],
		['deleteThread', 'agent:update'],
	])('%s uses %s', (handlerName, scope) => {
		expect(routes.get(handlerName)?.accessScope?.scope).toBe(scope);
	});

	it('omits internal ownership fields from a thread response', async () => {
		const agentExecutionService = mock<AgentExecutionService>();
		const memoryTraceService = mock<AgentMemoryTraceService>();
		const memory = { recalls: {}, flags: {} };
		memoryTraceService.getThreadMemory.mockResolvedValue(memory);
		const controller = new AgentThreadsController(
			agentExecutionService,
			memoryTraceService,
			mock<AgentSessionLangSmithExportService>(),
			mock<AgentExecutionOrchestratorService>(),
			projectAgents(),
			mock<AgentSessionStopService>(),
		);
		agentExecutionService.getThreadDetail.mockResolvedValue({
			thread: mock<AgentExecutionThread>({
				id: 'thread-1',
				ownerId: 'user-1',
				accessScope: 'user',
				owner: null,
			}),
			executions: [],
		});

		const result = await controller.getThread({
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: { id: 'user-1' },
		} as never);

		expect(result.thread).toMatchObject({ id: 'thread-1' });
		expect(result.thread).not.toHaveProperty('ownerId');
		expect(result.thread).not.toHaveProperty('accessScope');
		expect(result.thread).not.toHaveProperty('owner');
		expect(result.memory).toBe(memory);
		expect(memoryTraceService.getThreadMemory).toHaveBeenCalledWith({
			agentId: 'agent-1',
			projectId: 'project-1',
			userId: 'user-1',
			threadId: 'thread-1',
			executions: [],
		});
	});
});

describe('AgentThreadsController task approval', () => {
	it('passes the posted tool call id to the resume', async () => {
		const orchestrator = mock<AgentExecutionOrchestratorService>();
		const controller = new AgentThreadsController(
			mock<AgentExecutionService>(),
			mock<AgentMemoryTraceService>(),
			mock<AgentSessionLangSmithExportService>(),
			orchestrator,
			projectAgents(),
			mock<AgentSessionStopService>(),
		);
		const user = mock<User>({ id: 'user-1' });
		const req = mock<
			AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>
		>({
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user,
		});
		const response = { toolCallId: 'from-response', resumeData: { approved: false } };

		const result = await controller.resumeTaskApproval(req, response as never, {
			toolCallId: 'call-1',
			resumeData: { approved: true },
		});

		expect(result).toEqual({ success: true });
		expect(orchestrator.resumeTaskApproval).toHaveBeenCalledWith({
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			user,
			toolCallId: 'call-1',
			resumeData: { approved: true },
		});
	});
});

describe('AgentThreadsController session details', () => {
	it.each([
		['private root', 'user', null, 'chat', true],
		['MCP root', 'user', null, 'mcp', false],
		['Instance AI root', 'user', null, 'instance-ai', false],
		['shared root', 'project', null, 'mcp', false],
		['child', 'user', 'parent', 'mcp', false],
		['legacy sub-agent', 'user', null, 'subagent', false],
		['source-less private root', 'user', null, null, true],
	] as const)(
		'returns origin and Preview eligibility for a %s session',
		async (_name, accessScope, parentThreadId, source, expected) => {
			const service = mock<AgentExecutionService>();
			const controller = new AgentThreadsController(
				service,
				mock<AgentMemoryTraceService>(),
				mock<AgentSessionLangSmithExportService>(),
				mock<AgentExecutionOrchestratorService>(),
				projectAgents(),
				mock<AgentSessionStopService>(),
			);
			service.getThreadDetail.mockResolvedValue({
				thread: mock<AgentExecutionThread>({
					id: 'thread-1',
					agentId: 'agent-1',
					projectId: 'project-1',
					ownerId: 'user-1',
					accessScope,
					parentThreadId,
					taskId: null,
				}),
				executions: [mock<AgentExecution>({ source: null }), mock<AgentExecution>({ source })],
			});
			const result = await controller.getThread(
				mock<AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>>({
					params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
					user: mock<User>({ id: 'user-1' }),
				}),
			);

			expect(result.thread.canContinueInPreview).toBe(expected);
			expect(result.thread.source).toBe(source);
			expect(result.thread).not.toHaveProperty('ownerId');
			expect(result.thread).not.toHaveProperty('accessScope');
		},
	);
});

describe('AgentThreadsController project ownership', () => {
	function setup() {
		const service = mock<AgentExecutionService>();
		const controller = new AgentThreadsController(
			service,
			mock<AgentMemoryTraceService>(),
			mock<AgentSessionLangSmithExportService>(),
			mock<AgentExecutionOrchestratorService>(),
			projectAgents(),
			mock<AgentSessionStopService>(),
		);
		return { service, controller };
	}

	function threadRequest(agentId: string) {
		return mock<AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>>({
			params: { projectId: 'project-1', agentId, threadId: 'thread-1' },
			user: mock<User>({ id: 'user-1' }),
		});
	}

	it.each([
		'listThreads',
		'getThread',
		'exportThreadToLangSmith',
		'resumeTaskApproval',
		'stopSession',
		'deleteThread',
	] as const)('rejects an instance agent on %s', async (route) => {
		const { service, controller } = setup();
		const request = threadRequest('instance-agent');
		service.deleteThread.mockResolvedValue(true);
		const result =
			route === 'listThreads'
				? controller.listThreads(request, mock(), {})
				: route === 'resumeTaskApproval'
					? controller.resumeTaskApproval(request, mock(), { toolCallId: 'call-1', resumeData: {} })
					: controller[route](request);

		await expect(result).rejects.toThrow(NotFoundError);
		expect(service.getThreadDetail).not.toHaveBeenCalled();
		expect(service.deleteThread).not.toHaveBeenCalled();
	});

	it('deletes a project agent thread', async () => {
		const { service, controller } = setup();
		service.deleteThread.mockResolvedValue(true);

		await expect(controller.deleteThread(threadRequest('agent-1'))).resolves.toEqual({
			success: true,
		});
		expect(service.deleteThread).toHaveBeenCalledWith('project-1', 'agent-1', 'thread-1', 'user-1');
	});
});

describe('AgentThreadsController stopSession', () => {
	it('passes the project, Agent, session, and user to the stop service', async () => {
		const stopService = mock<AgentSessionStopService>();
		const controller = new AgentThreadsController(
			mock<AgentExecutionService>(),
			mock<AgentMemoryTraceService>(),
			mock<AgentSessionLangSmithExportService>(),
			mock<AgentExecutionOrchestratorService>(),
			projectAgents(),
			stopService,
		);
		stopService.stopSession.mockResolvedValue({ cancelRequested: true });
		const request = mock<
			AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>
		>({
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: mock<User>({ id: 'user-1' }),
		});

		await expect(controller.stopSession(request)).resolves.toEqual({ cancelRequested: true });
		expect(stopService.stopSession).toHaveBeenCalledExactlyOnceWith(
			'project-1',
			'agent-1',
			'thread-1',
			'user-1',
		);
	});
});
