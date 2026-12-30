import { mockLogger } from '@n8n/backend-test-utils';
import type { UrlService } from '@n8n/backend-services';
import type { Project, ProjectRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { WorkflowExecutionService } from '@/workflows/workflow-execution.service';

import { AgentErrorWorkflowService } from '../agent-error-workflow.service';
import type { ProjectAgent } from '../entities/agent.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentRepository } from '../repositories/agent.repository';

describe('AgentErrorWorkflowService', () => {
	const logger = mockLogger();
	let agentRepository: AgentRepository;
	let threadRepository: AgentExecutionThreadRepository;
	let projectRepository: ProjectRepository;
	let urlService: UrlService;
	let workflowExecutionService: WorkflowExecutionService;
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

	it('uses the draft schema for test chat', async () => {
		threadRepository.findOneBy.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', isReplay: false, testChat: true }),
		);

		await service.maybeStart({ ...params, runType: 'test' });

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).toHaveBeenCalledWith(
			'wf-draft',
			expect.objectContaining({
				execution: expect.objectContaining({ mode: 'test' }),
			}),
			expect.anything(),
		);
	});

	it('uses the published schema for a production sub-agent', async () => {
		threadRepository.findOneBy.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', isReplay: false, testChat: true }),
		);

		await service.maybeStart({ ...params, source: 'subagent', runType: 'test' });

		expect(workflowExecutionService.executeErrorWorkflowFromAgent).toHaveBeenCalledWith(
			'wf-published',
			expect.anything(),
			expect.anything(),
		);
	});

	it('does not throw when starting the error workflow fails', async () => {
		workflowExecutionService.executeErrorWorkflowFromAgent.mockRejectedValue(new Error('denied'));

		await expect(service.maybeStart(params)).resolves.toBeUndefined();
	});
});
