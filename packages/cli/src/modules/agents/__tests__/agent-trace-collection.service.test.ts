import { mockLogger } from '@n8n/backend-test-utils';
import type { TelemetryProxy } from '@n8n/backend-services';
import type { AgentsConfig, GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import type { AiService } from '@/services/ai.service';

import { AgentRuntimeCacheService } from '../agent-runtime-cache.service';
import { AgentSessionLangSmithExportService } from '../agent-session-langsmith-export.service';
import { AgentTraceCollectionService } from '../agent-trace-collection.service';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentRepository } from '../repositories/agent.repository';

const turn = {
	projectId: 'project-1',
	agentId: 'agent-1',
	threadId: 'thread-1',
	executionId: 'execution-1',
	userId: 'user-1',
};

function setup(
	options: {
		allowed?: boolean;
		proxyEnabled?: boolean;
		collecting?: boolean;
		diagnosticsEnabled?: boolean;
	} = {},
) {
	const agentsConfig = mock<AgentsConfig>({ allowReportingTraces: options.allowed ?? true });
	const aiService = mock<AiService>();
	aiService.isProxyEnabled.mockReturnValue(options.proxyEnabled ?? true);
	const agentRepository = mock<AgentRepository>();
	agentRepository.findCollectTraces.mockResolvedValue(options.collecting ?? true);
	agentRepository.setCollectTraces.mockResolvedValue(true);
	const threadRepository = mock<AgentExecutionThreadRepository>();
	threadRepository.findOneBy.mockResolvedValue(
		mock<AgentExecutionThread>({ id: 'thread-1', parentThreadId: null }),
	);
	const runtimeCache = mock<AgentRuntimeCacheService>();
	Container.set(AgentRuntimeCacheService, runtimeCache);
	const exportService = mock<AgentSessionLangSmithExportService>();
	exportService.exportTurn.mockResolvedValue({ traceId: 'trace-1' });
	Container.set(AgentSessionLangSmithExportService, exportService);
	const logger = mockLogger();
	vi.mocked(logger.scoped).mockReturnValue(logger);

	const globalConfig = mock<GlobalConfig>({
		diagnostics: { enabled: options.diagnosticsEnabled ?? true },
	});
	const telemetry = mock<TelemetryProxy>();

	const service = new AgentTraceCollectionService(
		logger,
		agentsConfig,
		globalConfig,
		aiService,
		telemetry,
		agentRepository,
		threadRepository,
	);
	return {
		service,
		agentRepository,
		threadRepository,
		runtimeCache,
		exportService,
		logger,
		telemetry,
	};
}

describe('AgentTraceCollectionService', () => {
	afterEach(() => {
		Container.reset();
	});

	describe('isCollecting', () => {
		it('is true when the instance allows it and the agent opted in', async () => {
			const { service } = setup();

			expect(await service.isCollecting('agent-1')).toBe(true);
		});

		it('is false when the instance does not allow trace reporting', async () => {
			const { service, agentRepository } = setup({ allowed: false });

			expect(await service.isCollecting('agent-1')).toBe(false);
			expect(agentRepository.findCollectTraces).not.toHaveBeenCalled();
		});

		it('is false when the agent did not opt in', async () => {
			const { service } = setup({ collecting: false });

			expect(await service.isCollecting('agent-1')).toBe(false);
		});
	});

	describe('canSendFeedback', () => {
		it('is true when the agent collects traces and the instance shares diagnostics', async () => {
			const { service } = setup();

			expect(await service.canSendFeedback('agent-1')).toBe(true);
		});

		it('is false when the instance does not share diagnostics', async () => {
			const { service, agentRepository } = setup({ diagnosticsEnabled: false });

			expect(await service.canSendFeedback('agent-1')).toBe(false);
			expect(agentRepository.findCollectTraces).not.toHaveBeenCalled();
		});

		it('is false when the agent does not collect traces', async () => {
			const { service } = setup({ collecting: false });

			expect(await service.canSendFeedback('agent-1')).toBe(false);
		});
	});

	describe('setCollecting', () => {
		it('stores the choice and rebuilds the agent runtime', async () => {
			const { service, agentRepository, runtimeCache } = setup();

			await service.setCollecting({ projectId: 'project-1', agentId: 'agent-1', enabled: false });

			expect(agentRepository.setCollectTraces).toHaveBeenCalledWith('project-1', 'agent-1', false);
			expect(runtimeCache.clearRuntimes).toHaveBeenCalledWith('agent-1');
		});

		it('rejects when the instance does not allow trace reporting', async () => {
			const { service, agentRepository } = setup({ allowed: false });

			await expect(
				service.setCollecting({ projectId: 'project-1', agentId: 'agent-1', enabled: true }),
			).rejects.toThrow(NotFoundError);
			expect(agentRepository.setCollectTraces).not.toHaveBeenCalled();
		});

		it('rejects when the agent is not in the project', async () => {
			const { service, agentRepository, runtimeCache } = setup();
			agentRepository.setCollectTraces.mockResolvedValue(false);

			await expect(
				service.setCollecting({ projectId: 'project-1', agentId: 'agent-1', enabled: true }),
			).rejects.toThrow(NotFoundError);
			expect(runtimeCache.clearRuntimes).not.toHaveBeenCalled();
		});
	});

	describe('collectTurn', () => {
		it('exports the turn of an agent that opted in', async () => {
			const { service, exportService } = setup();

			await service.collectTurn(turn);

			expect(exportService.exportTurn).toHaveBeenCalledWith(
				expect.objectContaining({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					executionId: 'execution-1',
					tokenSubject: 'user-1',
				}),
			);
		});

		it('uses the project as the token subject when no user started the turn', async () => {
			const { service, exportService } = setup();

			await service.collectTurn({ ...turn, userId: undefined });

			expect(exportService.exportTurn).toHaveBeenCalledWith(
				expect.objectContaining({ tokenSubject: 'project-1' }),
			);
		});

		it('includes a sub-agent session only when that agent also opted in', async () => {
			const { service, exportService, agentRepository } = setup();
			await service.collectTurn(turn);
			const { includeChildSession } = exportService.exportTurn.mock.calls[0][0];

			agentRepository.findCollectTraces.mockResolvedValueOnce(false);
			expect(await includeChildSession('child-agent')).toBe(false);
			agentRepository.findCollectTraces.mockResolvedValueOnce(true);
			expect(await includeChildSession('child-agent')).toBe(true);
		});

		it('skips the turn when the agent did not opt in', async () => {
			const { service, exportService } = setup({ collecting: false });

			await service.collectTurn(turn);

			expect(exportService.exportTurn).not.toHaveBeenCalled();
		});

		it('skips the turn when the instance does not allow trace reporting', async () => {
			const { service, exportService } = setup({ allowed: false });

			await service.collectTurn(turn);

			expect(exportService.exportTurn).not.toHaveBeenCalled();
		});

		it('skips the turn when the AI proxy is disabled', async () => {
			const { service, exportService } = setup({ proxyEnabled: false });

			await service.collectTurn(turn);

			expect(exportService.exportTurn).not.toHaveBeenCalled();
		});

		it('skips a sub-agent session because the parent turn includes it', async () => {
			const { service, exportService, threadRepository } = setup();
			threadRepository.findOneBy.mockResolvedValue(
				mock<AgentExecutionThread>({ id: 'thread-1', parentThreadId: 'parent-thread' }),
			);

			await service.collectTurn(turn);

			expect(exportService.exportTurn).not.toHaveBeenCalled();
		});

		it('logs a failed export without throwing', async () => {
			const { service, exportService, logger } = setup();
			exportService.exportTurn.mockRejectedValue(new Error('upstream unavailable'));

			await expect(service.collectTurn(turn)).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to collect agent turn trace',
				expect.objectContaining({ executionId: 'execution-1', error: 'upstream unavailable' }),
			);
		});
	});

	describe('reportFeedback', () => {
		const feedback = {
			agentId: 'agent-1',
			projectId: 'project-1',
			threadId: 'thread-1',
			runId: 'run-1',
			category: 'bug' as const,
			severity: 'blocked' as const,
			summary: 'The CRM tool failed for robin@example.com.',
			toolName: 'crm_update_contact',
		};

		it('sends the feedback to the n8n team without personal data', async () => {
			const { service, telemetry } = setup();

			await service.reportFeedback(feedback);

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.AGENT_SENT_FEEDBACK, {
				agent_id: 'agent-1',
				project_id: 'project-1',
				thread_id: 'thread-1',
				run_id: 'run-1',
				category: 'bug',
				severity: 'blocked',
				summary: expect.not.stringContaining('robin@example.com'),
				tool_name: 'crm_update_contact',
			});
		});

		it('sends nothing when the instance does not share data', async () => {
			const { service, telemetry } = setup({ diagnosticsEnabled: false });

			await service.reportFeedback(feedback);

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('sends nothing when the owner turned collection off during the turn', async () => {
			const { service, telemetry } = setup({ collecting: false });

			await service.reportFeedback(feedback);

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('sends nothing when the instance no longer allows trace reporting', async () => {
			const { service, telemetry } = setup({ allowed: false });

			await service.reportFeedback(feedback);

			expect(telemetry.track).not.toHaveBeenCalled();
		});
	});
});
