import { mockLogger } from '@n8n/backend-test-utils';
import type { UrlService } from '@n8n/backend-services';
import type { Project, ProjectRepository } from '@n8n/db';
import { mock, type MockProxy } from 'vitest-mock-extended';

import type { WorkflowExecutionService } from '@/workflows/workflow-execution.service';

import { AgentErrorWorkflowService } from '../agent-error-workflow.service';
import type { ProjectAgent } from '../entities/agent.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentRepository } from '../repositories/agent.repository';

describe('AgentErrorWorkflowService', () => {
	const logger = mockLogger();
	let agentRepository: MockProxy<AgentRepository>;
	let threadRepository: MockProxy<AgentExecutionThreadRepository>;
	let projectRepository: MockProxy<ProjectRepository>;
	let urlService: MockProxy<UrlService>;
	let workflowExecutionService: MockProxy<WorkflowExecutionService>;
	let service: AgentErrorWorkflowService;

	const params = {
		agentId: 'agent-1',
		agentName: 'Support',
		projectId: 'project-1',
		threadId: 'thread-1',
		executionId: 'execution-1',
		status: 'error' as const,
		error: 'boom',
		source: 'chat',
		runType: 'production' as const,
		errorHandling: { enabled: true, workflowId: 'wf-published' },
	};

	const draftSchema = {
		name: 'Support',
		model: 'openai/gpt-4o',
		instructions: 'Help',
		config: { errorHandling: { enabled: true, workflowId: 'wf-draft' } },
	};
	const publishedSchema = {
		name: 'Support',
		model: 'openai/gpt-4o',
		instructions: 'Help',
		config: { errorHandling: { enabled: true, workflowId: 'wf-published' } },
	};

	beforeEach(() => {
		agentRepository = mock<AgentRepository>();
		threadRepository = mock<AgentExecutionThreadRepository>();
		projectRepository = mock<ProjectRepository>();
		urlService = mock<UrlService>();
		workflowExecutionService = mock<WorkflowExecutionService>();
		urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example');
		threadRepository.findOneBy.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', isReplay: false, testChat: false }),
		);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			mock<ProjectAgent>({
				id: 'agent-1',
				name: 'Support',
				schema: draftSchema,
				activeVersion: { schema: publishedSchema },
			}),
		);
		projectRepository.findOneBy.mockResolvedValue(mock<Project>({ id: 'project-1', name: 'Ops' }));
		service = new AgentErrorWorkflowService(
			logger,
			agentRepository,
			threadRepository,
			projectRepository,
			urlService,
			workflowExecutionService,
		);
	});

	it('starts the published error workflow after a production error', async () => {
		await service.maybeStart(params);

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).toHaveBeenCalledWith(
			'wf-published',
			{
				agent: { id: 'agent-1', name: 'Support' },
				execution: {
					id: 'execution-1',
					url: 'https://n8n.example/projects/project-1/agents/agent-1/sessions/thread-1',
					threadId: 'thread-1',
					error: { message: 'boom' },
					source: 'chat',
					mode: 'production',
				},
			},
			expect.objectContaining({ id: 'project-1' }),
		);
	});

	it.each(['success', 'cancelled'] as const)('does not start on status %s', async (status) => {
		await service.maybeStart({ ...params, status });

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).not.toHaveBeenCalled();
	});

	it('skips a replay thread', async () => {
		threadRepository.findOneBy.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', isReplay: true, testChat: false }),
		);

		await service.maybeStart(params);

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).not.toHaveBeenCalled();
	});

	it('skips an evaluation turn before the thread is marked as a replay', async () => {
		await service.maybeStart({ ...params, evaluationTurn: true });

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).not.toHaveBeenCalled();
	});

	it('uses the draft schema for test chat', async () => {
		threadRepository.findOneBy.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', isReplay: false, testChat: true }),
		);

		await service.maybeStart({
			...params,
			runType: 'test',
			errorHandling: { enabled: true, workflowId: 'wf-draft' },
		});

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).toHaveBeenCalledWith(
			'wf-draft',
			expect.objectContaining({
				execution: expect.objectContaining({ mode: 'test' }),
			}),
			expect.anything(),
		);
	});

	it('does not start the published error workflow when a test sub-agent draft has error handling off', async () => {
		threadRepository.findOneBy.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', isReplay: false, testChat: true }),
		);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			mock<ProjectAgent>({
				id: 'agent-1',
				name: 'Support',
				schema: {
					...draftSchema,
					config: { errorHandling: { enabled: false } },
				},
				activeVersion: { schema: publishedSchema },
			}),
		);

		await service.maybeStart({
			...params,
			source: 'subagent',
			runType: 'test',
			errorHandling: { enabled: false },
		});

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).not.toHaveBeenCalled();
	});

	it('starts the error workflow captured for the turn after a later publication', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			mock<ProjectAgent>({
				id: 'agent-1',
				name: 'Support',
				schema: draftSchema,
				activeVersion: {
					schema: {
						...publishedSchema,
						config: { errorHandling: { enabled: true, workflowId: 'wf-later' } },
					},
				},
			}),
		);

		await service.maybeStart({
			...params,
			errorHandling: { enabled: true, workflowId: 'wf-turn' },
		});

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).toHaveBeenCalledWith(
			'wf-turn',
			expect.anything(),
			expect.anything(),
		);
	});

	it('does not throw when starting the error workflow fails', async () => {
		workflowExecutionService.executeErrorWorkflowFromAgent.mockRejectedValue(new Error('denied'));

		await expect(service.maybeStart(params)).resolves.toBeUndefined();
	});
});
