import type { Logger } from '@n8n/backend-common';
import type { InstanceAiConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';

import type { AssistantUsageRepository } from '../database/assistant-usage.repository';
import { AssistantUsageService } from '../assistant-usage.service';

const scope = { userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' };

function setup(config: Partial<InstanceAiConfig> = {}) {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const repository = mock<AssistantUsageRepository>();
	const service = new AssistantUsageService(
		logger,
		repository,
		mock<InstanceAiConfig>({ usageMaxAgeDays: 365, ...config }),
	);
	return { logger, repository, service };
}

describe('AssistantUsageService', () => {
	describe('recordAction', () => {
		it('records the action with its details', async () => {
			const { repository, service } = setup();

			await service.recordAction(scope, {
				type: 'card-answered',
				data: { toolName: 'workflows', approved: false },
			});

			expect(repository.addEvent).toHaveBeenCalledWith(
				{ ...scope, type: 'card-answered', data: { toolName: 'workflows', approved: false } },
				{},
			);
		});

		it('logs and continues when the record fails', async () => {
			const { repository, service, logger } = setup();
			repository.addEvent.mockRejectedValue(new Error('db down'));

			await expect(service.recordAction(scope, { type: 'message-sent' })).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith('Failed to record Assistant usage', {
				threadId: 'thread-1',
				type: 'message-sent',
				error: 'db down',
			});
		});
	});

	describe('recordThreadAction', () => {
		it('records the action without a project, for the repository to find', async () => {
			const { repository, service } = setup();
			const rating = {
				type: 'response-rated' as const,
				resourceType: 'agent-execution' as const,
				resourceId: 'execution-1',
				data: { rating: 'up' as const },
			};

			await service.recordThreadAction({ userId: 'user-1', threadId: 'thread-1' }, rating);

			expect(repository.addThreadEvent).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', ...rating },
				{},
			);
		});
	});

	describe('recordAutoApproval', () => {
		it('records the tool of the approved action and who decided', async () => {
			const { repository, service } = setup();

			await service.recordAutoApproval(scope, { toolName: 'workflows', decidedBy: 'judge' });

			expect(repository.addEvent).toHaveBeenCalledWith(
				{
					...scope,
					type: 'action-auto-approved',
					data: { toolName: 'workflows', decidedBy: 'judge' },
				},
				{},
			);
		});
	});

	describe('recordArtifact', () => {
		it('skips an artifact that the tool only read', async () => {
			const { repository, service } = setup();

			await service.recordArtifact(scope, { type: 'data-table', id: 'dt-1' });

			expect(repository.addResourceEvent).not.toHaveBeenCalled();
		});

		it('records a created resource in the project of the resource', async () => {
			const { repository, service } = setup();

			await service.recordArtifact(scope, {
				type: 'data-table',
				id: 'dt-1',
				projectId: 'project-2',
				change: 'created',
			});

			expect(repository.addResourceEvent).toHaveBeenCalledWith(
				{
					type: 'resource-created',
					userId: 'user-1',
					threadId: 'thread-1',
					projectId: 'project-2',
					resourceType: 'data-table',
					resourceId: 'dt-1',
				},
				{},
			);
		});

		it('records a changed resource, in the project of the thread when the resource has none', async () => {
			const { repository, service } = setup();

			await service.recordArtifact(scope, { type: 'agent', id: 'agent-1', change: 'modified' });

			expect(repository.addResourceEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'resource-modified',
					projectId: 'project-1',
					resourceType: 'agent',
				}),
				{},
			);
		});
	});

	describe('recordTokens', () => {
		const tokens = (model: string, uncachedInput: number, output: number, cacheRead = 0) => ({
			type: 'llmTokens' as const,
			model,
			uncachedInput,
			cacheRead,
			cacheWrite: 0,
			output,
		});

		it('records one row for each item, with cache reads and writes in the input', async () => {
			const { repository, service } = setup();

			await service.recordTokens(scope, [
				{ ...tokens('anthropic/claude-sonnet-5-5', 100, 20, 1000), cacheWrite: 300 },
				tokens('anthropic/claude-haiku-5-5', 7, 3),
			]);

			expect(repository.addTokenUsage).toHaveBeenCalledWith(
				[
					{
						...scope,
						model: 'anthropic/claude-sonnet-5-5',
						inputTokens: 1400,
						outputTokens: 20,
						cacheReadTokens: 1000,
						cacheWriteTokens: 300,
					},
					{
						...scope,
						model: 'anthropic/claude-haiku-5-5',
						inputTokens: 7,
						outputTokens: 3,
						cacheReadTokens: 0,
						cacheWriteTokens: 0,
					},
				],
				{},
			);
		});

		it('drops an item without tokens', async () => {
			const { repository, service } = setup();

			await service.recordTokens(scope, [tokens('anthropic/claude-haiku-5-5', 0, 0)]);

			expect(repository.addTokenUsage).toHaveBeenCalledWith([], {});
		});
	});

	describe('getByTime', () => {
		it('fills empty UTC days with zero users and token counts', async () => {
			const { repository, service } = setup();
			repository.countByDay.mockResolvedValue([]);

			const days = await service.getByTime({
				startDate: new Date('2026-11-09T23:00:00Z'),
				endDate: new Date('2026-11-10T01:00:00Z'),
			});

			const empty = {
				activeUsers: 0,
				conversations: 0,
				messages: 0,
				workflowsCreated: 0,
				agentsCreated: 0,
				dataTablesCreated: 0,
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			};
			expect(days).toEqual([
				{ date: '2026-11-09', ...empty },
				{ date: '2026-11-10', ...empty },
			]);
		});
	});

	describe('getUsage', () => {
		it('returns every day of the range in the time zone, with zeros for days without usage', async () => {
			const { repository, service } = setup();
			repository.summarize.mockResolvedValue({
				conversations: 1,
				messages: 2,
				activeUsers: 1,
				workflowsCreated: 1,
				agentsCreated: 0,
				dataTablesCreated: 0,
				inputTokens: 1200,
				outputTokens: 80,
				cacheReadTokens: 200,
				cacheWriteTokens: 100,
			});
			repository.countByDay.mockResolvedValue([
				{
					date: '2026-11-11',
					conversations: 1,
					messages: 2,
					workflowsCreated: 1,
					agentsCreated: 0,
					dataTablesCreated: 0,
					inputTokens: 1200,
					outputTokens: 80,
					activeUsers: 1,
					cacheReadTokens: 200,
					cacheWriteTokens: 100,
				},
			]);

			const usage = await service.getUsage({
				// 23:00 UTC on the 9th is the 10th in Berlin.
				startDate: new Date('2026-11-09T23:00:00.000Z'),
				endDate: new Date('2026-11-12T10:00:00.000Z'),
				timeZone: 'Europe/Berlin',
			});

			expect(usage.summary).not.toHaveProperty('inputTokens');
			expect(usage.byDay[1]).not.toHaveProperty('activeUsers');
			expect(usage.byDay[1]).not.toHaveProperty('cacheReadTokens');
			expect(usage.byDay.map((day) => [day.date, day.messages, day.inputTokens])).toEqual([
				['2026-11-10', 0, 0],
				['2026-11-11', 2, 1200],
				['2026-11-12', 0, 0],
			]);
			expect(repository.countByDay).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: undefined }),
				'Europe/Berlin',
				{},
			);
		});
	});

	describe('report pages', () => {
		const page = {
			startDate: new Date('2026-11-01T00:00:00Z'),
			endDate: new Date('2026-11-30T23:59:59Z'),
			offset: 2,
			limit: 1,
		};
		const counts = {
			conversations: 1,
			messages: 2,
			workflowsCreated: 1,
			agentsCreated: 0,
			dataTablesCreated: 0,
			inputTokens: 1200,
			outputTokens: 80,
			cacheReadTokens: 200,
			cacheWriteTokens: 100,
		};

		it('returns IDs and last use without user details', async () => {
			const { repository, service } = setup();
			const user = { ...counts, userId: 'user-1', lastUsedAt: '2026-11-09T10:00:00Z' };
			repository.countByUser.mockResolvedValue({
				count: 3,
				data: [{ ...user, firstName: 'Alice', lastName: null, email: 'alice@example.com' }],
			});

			const result = await service.getByUser({
				...page,
				projectId: 'p1',
				sortBy: 'lastUsedAt:asc',
			});

			expect(result).toEqual({ data: [user], count: 3 });
			expect(repository.countByUser).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'p1' }),
				{ skip: 2, take: 1, sortBy: 'lastUsedAt:asc' },
				{},
			);
		});

		it('returns IDs and active users without project details', async () => {
			const { repository, service } = setup();
			const project = { ...counts, projectId: 'p1', activeUsers: 1 };
			repository.countByProject.mockResolvedValue({
				count: 4,
				data: [{ ...project, name: 'Personal', type: 'personal' }],
			});

			const result = await service.getByProject({ ...page, sortBy: 'messages:asc' });

			expect(result).toEqual({ data: [project], count: 4 });
			expect(repository.countByProject).toHaveBeenCalledWith(
				{ startDate: page.startDate, endDate: page.endDate },
				{ skip: 2, take: 1, sortBy: 'messages:asc' },
				{},
			);
		});
	});

	describe('getUsers', () => {
		it('sorts by messages when no sort is given', async () => {
			const { repository, service } = setup();
			repository.countByUser.mockResolvedValue({ count: 0, data: [] });
			const query = { startDate: new Date(), endDate: new Date(), skip: 20, take: 10 };

			await service.getUsers(query);

			expect(repository.countByUser).toHaveBeenCalledWith(
				expect.anything(),
				{ skip: 20, take: 10, sortBy: 'messages:desc' },
				{},
			);
		});
	});

	describe('getProjects', () => {
		it('sorts by tokens when no sort is given', async () => {
			const { repository, service } = setup();
			repository.countByProject.mockResolvedValue({ count: 0, data: [] });
			const startDate = new Date('2026-11-01T00:00:00.000Z');
			const endDate = new Date('2026-11-30T23:59:59.999Z');

			await service.getProjects({ startDate, endDate, skip: 20, take: 10 });

			expect(repository.countByProject).toHaveBeenCalledWith(
				{ startDate, endDate },
				{ skip: 20, take: 10, sortBy: 'tokens:desc' },
				{},
			);
		});
	});

	describe('pruneOldEvents', () => {
		it('deletes the events past the retention period', async () => {
			const { repository, service } = setup({ usageMaxAgeDays: 30 });
			repository.deleteCreatedBefore.mockResolvedValue(3);
			const now = new Date('2026-11-30T00:00:00.000Z').getTime();

			await service.pruneOldEvents(now);

			expect(repository.deleteCreatedBefore).toHaveBeenCalledWith(
				new Date('2026-10-31T00:00:00.000Z'),
				{},
			);
		});
	});
});
