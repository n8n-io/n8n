import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type {
	ComparisonRow,
	ModelComparisonRepository,
} from '../../repositories/model-comparison.repository';
import type {
	ModelComparisonRunRepository,
	RunRow,
} from '../../repositories/model-comparison-run.repository';
import { ModelComparisonService } from '../model-comparison.service';
import type { ModelComparisonRunner } from '../model-comparison-runner.service';

const comparison = (id: string, overrides: Partial<ComparisonRow> = {}) =>
	({
		id,
		agentId: 'agent-1',
		projectId: 'project-1',
		createdBy: 'user-1',
		status: 'completed',
		baseline: { model: 'openai/gpt-4o-mini', credential: 'c1' },
		models: [
			{ model: 'openai/gpt-4o', credential: 'c1' },
			{ model: 'anthropic/claude-sonnet-4', credential: 'c2' },
		],
		repeats: 2,
		error: null,
		startedAt: null,
		finishedAt: null,
		createdAt: new Date('2026-12-04T10:00:00.000Z'),
		updatedAt: new Date('2026-12-04T10:00:00.000Z'),
		...overrides,
	}) as ComparisonRow;

const run = (id: string, status: RunRow['status']) =>
	({
		id,
		comparisonId: 'cmp-1',
		goldCaseId: 'case-1',
		originalThreadId: 'thread-1',
		caseTitle: 'Where is my order?',
		modelKey: 'openai/gpt-4o@c1',
		model: 'openai/gpt-4o',
		isBaseline: false,
		repeatIndex: 0,
		status,
		verdict: null,
		sessionId: null,
		deviations: 0,
	}) as RunRow;

describe('ModelComparisonService', () => {
	const comparisons = mock<ModelComparisonRepository>();
	const runs = mock<ModelComparisonRunRepository>();
	const runner = mock<ModelComparisonRunner>();
	const service = () => new ModelComparisonService(comparisons, runs, runner);

	beforeEach(() => {
		vi.clearAllMocks();
		runs.listByComparison.mockResolvedValue([]);
	});

	describe('get', () => {
		it('builds the report of a comparison of the agent', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1'));
			runs.listByComparison.mockResolvedValue([run('r1', 'completed'), run('r2', 'queued')]);

			const report = await service().get('agent-1', 'cmp-1');

			expect(comparisons.find).toHaveBeenCalledWith('agent-1', 'cmp-1');
			expect(report).toMatchObject({ id: 'cmp-1', totalRuns: 2, finishedRuns: 1 });
		});

		it('refuses a comparison that the agent does not have', async () => {
			comparisons.find.mockResolvedValue(null);

			await expect(service().get('agent-2', 'cmp-1')).rejects.toThrow(NotFoundError);
		});
	});

	describe('list', () => {
		it('lists the comparisons of the agent with the progress of each', async () => {
			comparisons.listByAgent.mockResolvedValue([
				comparison('cmp-2', { status: 'running' }),
				comparison('cmp-1'),
			]);
			runs.listByComparison.mockImplementation(async (id) =>
				id === 'cmp-2' ? [run('a', 'completed'), run('b', 'running'), run('c', 'cancelled')] : [],
			);

			const list = await service().list('agent-1');

			expect(comparisons.listByAgent).toHaveBeenCalledWith('agent-1');
			expect(list).toEqual([
				{
					id: 'cmp-2',
					status: 'running',
					createdAt: '2026-12-04T10:00:00.000Z',
					baselineModelKey: 'openai/gpt-4o-mini@c1',
					modelKeys: ['openai/gpt-4o@c1', 'anthropic/claude-sonnet-4@c2'],
					repeats: 2,
					totalRuns: 3,
					finishedRuns: 2,
				},
				expect.objectContaining({ id: 'cmp-1', totalRuns: 0, finishedRuns: 0 }),
			]);
		});
	});

	describe('remove', () => {
		it('refuses a comparison that the agent does not have', async () => {
			comparisons.find.mockResolvedValue(null);

			await expect(service().remove('agent-1', 'cmp-1')).rejects.toThrow(NotFoundError);
			expect(comparisons.remove).not.toHaveBeenCalled();
		});

		it('stops the job of a running comparison, then removes it', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1', { status: 'running' }));
			comparisons.remove.mockResolvedValue(true);

			await service().remove('agent-1', 'cmp-1');

			expect(runner.cancel).toHaveBeenCalledWith('agent-1', 'cmp-1');
			expect(comparisons.remove).toHaveBeenCalledWith('agent-1', 'cmp-1');
			expect(runner.cancel.mock.invocationCallOrder[0]).toBeLessThan(
				comparisons.remove.mock.invocationCallOrder[0],
			);
		});
	});
});
