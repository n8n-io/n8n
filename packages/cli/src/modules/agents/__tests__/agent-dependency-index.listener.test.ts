import type { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import type { WorkflowsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';

import { AgentDependencyIndexListener } from '../agent-dependency-index.listener';
import { AgentDependencyIndexService } from '../agent-dependency-index.service';
import type { AgentCredentialDependencyRepository } from '../repositories/agent-credential-dependency.repository';
import type { AgentWorkflowDependencyRepository } from '../repositories/agent-workflow-dependency.repository';
import type { AgentRepository } from '../repositories/agent.repository';

describe('AgentDependencyIndexListener', () => {
	const eventService = new EventService();
	const credentialDependencyRepository = mock<AgentCredentialDependencyRepository>();
	const workflowDependencyRepository = mock<AgentWorkflowDependencyRepository>();
	const agentRepository = mock<AgentRepository>();
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const indexService = new AgentDependencyIndexService(
		credentialDependencyRepository,
		workflowDependencyRepository,
		agentRepository,
		logger,
		mock<WorkflowsConfig>({ indexingBatchSize: 2 }),
	);
	new AgentDependencyIndexListener(logger, eventService, indexService).init();

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('refreshes dependency index entries on agent-saved', async () => {
		eventService.emit('agent-saved', { agentId: 'agent-a' });
		await new Promise(setImmediate);

		expect(credentialDependencyRepository.refreshForAgent).toHaveBeenCalledWith('agent-a', {});
		expect(workflowDependencyRepository.refreshForAgent).toHaveBeenCalledWith('agent-a', {});
	});

	it('removes dependency index entries on agent-deleted', async () => {
		eventService.emit('agent-deleted', { agentId: 'agent-a', projectId: 'project-1' });
		await new Promise(setImmediate);

		expect(credentialDependencyRepository.removeForAgent).toHaveBeenCalledWith('agent-a', {});
		expect(workflowDependencyRepository.removeForAgent).toHaveBeenCalledWith('agent-a', {});
	});

	it('logs and swallows a failing index refresh', async () => {
		credentialDependencyRepository.refreshForAgent.mockRejectedValue(new Error('db down'));

		eventService.emit('agent-saved', { agentId: 'agent-a' });
		await new Promise(setImmediate);

		expect(logger.error).toHaveBeenCalledWith('Failed to refresh dependency index', {
			error: expect.any(Error),
		});
	});
});
