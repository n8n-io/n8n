import { Person, type User, type UserRepository } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentPublishHistoryRepository } from '@/modules/agents/repositories/agent-publish-history.repository';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import type {
	ComparisonRow,
	ModelComparisonRepository,
} from '../../repositories/model-comparison.repository';
import type {
	DismissalRow,
	ModelDismissalRepository,
} from '../../repositories/model-dismissal.repository';
import { QualityDecisionService } from '../quality-decision.service';

const COMPARISON_ID = '11111111-1111-4111-8111-111111111111';
const BASELINE = 'openai/gpt-4o@c1';
const CANDIDATE = 'openrouter/amazon/nova@c2';

const comparisonRow = (overrides: Partial<ComparisonRow> = {}) =>
	({
		id: COMPARISON_ID,
		agentId: 'agent-1',
		createdAt: new Date('2026-01-01T00:00:00Z'),
		startedAt: new Date('2026-01-01T00:00:00Z'),
		baseline: { model: 'openai/gpt-4o', credential: 'c1' },
		models: [{ model: 'openrouter/amazon/nova', credential: 'c2' }],
		candidateStartedAt: null,
		...overrides,
	}) as ComparisonRow;

/** A comparison in which the first run of the candidate started at 00:05. */
const triedComparison = (overrides: Partial<ComparisonRow> = {}) =>
	comparisonRow({ candidateStartedAt: { [CANDIDATE]: '2026-01-01T00:05:00.000Z' }, ...overrides });

const dismissalRow = (overrides: Partial<DismissalRow> = {}) =>
	({
		agentId: 'agent-1',
		baselineKey: BASELINE,
		modelKey: CANDIDATE,
		comparisonId: COMPARISON_ID,
		userId: 'user-1',
		createdAt: new Date('2026-01-02T00:00:00Z'),
		updatedAt: new Date('2026-01-02T00:00:00Z'),
		...overrides,
	}) as DismissalRow;

const activation = (createdAt: string, model: string, credential: string) => ({
	userId: 'user-2',
	author: 'Someone',
	createdAt: new Date(createdAt),
	model,
	credential,
});

describe('QualityDecisionService', () => {
	const user = mock<User>({ id: 'user-1' });
	const agents = mock<AgentRepository>();
	const dismissals = mock<ModelDismissalRepository>();
	const comparisons = mock<ModelComparisonRepository>();
	const publishHistory = mock<AgentPublishHistoryRepository>();
	const users = mock<UserRepository>();
	const service = new QualityDecisionService(
		agents,
		dismissals,
		comparisons,
		publishHistory,
		users,
	);

	beforeEach(() => {
		vi.resetAllMocks();
		agents.existsByIdAndProjectId.mockResolvedValue(true);
		dismissals.listByAgent.mockResolvedValue([]);
		comparisons.listByAgent.mockResolvedValue([]);
		publishHistory.listActivations.mockResolvedValue([]);
		users.findManyByIds.mockResolvedValue([]);
	});

	describe('list', () => {
		it('maps dismissals to the API shape with ISO dates and the name of the user', async () => {
			dismissals.listByAgent.mockResolvedValue([dismissalRow()]);
			users.findManyByIds.mockResolvedValue([
				Object.assign(new Person(), { id: 'user-1', firstName: 'Ada', lastName: 'Lovelace' }),
			]);

			const result = await service.list('p-1', 'agent-1');

			expect(result.dismissals).toEqual([
				{
					baselineKey: BASELINE,
					modelKey: CANDIDATE,
					userId: 'user-1',
					userName: 'Ada Lovelace',
					at: '2026-01-02T00:00:00.000Z',
					comparisonId: COMPARISON_ID,
				},
			]);
		});

		it('uses a null name when the user of a dismissal is gone', async () => {
			dismissals.listByAgent.mockResolvedValue([dismissalRow({ userId: null })]);

			const result = await service.list('p-1', 'agent-1');

			expect(result.dismissals[0]).toMatchObject({ userId: null, userName: null });
		});

		it('maps publish decisions with ISO dates', async () => {
			comparisons.listByAgent.mockResolvedValue([triedComparison()]);
			publishHistory.listActivations.mockResolvedValue([
				activation('2026-01-01T10:00:00Z', 'openai/gpt-4o', 'c1'),
				activation('2026-01-03T00:00:00Z', 'openrouter/amazon/nova', 'c2'),
			]);

			const result = await service.list('p-1', 'agent-1');

			expect(result.published).toEqual([
				{
					modelKey: CANDIDATE,
					decision: 'published',
					userId: 'user-2',
					userName: 'Someone',
					at: '2026-01-03T00:00:00.000Z',
					comparisonId: COMPARISON_ID,
				},
			]);
		});

		it('gives no credit to a comparison in which the model never started a run', async () => {
			// The comparison was cancelled before its runs started, then the user published the model.
			comparisons.listByAgent.mockResolvedValue([comparisonRow()]);
			publishHistory.listActivations.mockResolvedValue([
				activation('2026-01-01T10:00:00Z', 'openai/gpt-4o', 'c1'),
				activation('2026-01-03T00:00:00Z', 'openrouter/amazon/nova', 'c2'),
			]);

			expect((await service.list('p-1', 'agent-1')).published).toEqual([]);
			expect(comparisons.listByAgent).toHaveBeenCalledWith('agent-1');
		});

		it('gives no credit to a comparison in which the first run of the model started after the publish', async () => {
			comparisons.listByAgent.mockResolvedValue([
				triedComparison({ candidateStartedAt: { [CANDIDATE]: '2026-01-03T00:00:01.000Z' } }),
			]);
			publishHistory.listActivations.mockResolvedValue([
				activation('2026-01-01T10:00:00Z', 'openai/gpt-4o', 'c1'),
				activation('2026-01-03T00:00:00Z', 'openrouter/amazon/nova', 'c2'),
			]);

			expect((await service.list('p-1', 'agent-1')).published).toEqual([]);
		});

		it('keeps the undone publish on its comparison after a replay of the comparison', async () => {
			// 1. Publish A. 2. Compare B. 3. Publish B, then A again. 4. Replay the comparison: the
			// comparison starts again after the publishes, but the first start of B stays.
			comparisons.listByAgent.mockResolvedValue([
				triedComparison({
					startedAt: new Date('2026-01-05T00:00:00Z'),
					replayedAt: new Date('2026-01-05T00:00:00Z'),
				}),
			]);
			publishHistory.listActivations.mockResolvedValue([
				activation('2026-01-01T10:00:00Z', 'openai/gpt-4o', 'c1'),
				activation('2026-01-03T00:00:00Z', 'openrouter/amazon/nova', 'c2'),
				activation('2026-01-04T00:00:00Z', 'openai/gpt-4o', 'c1'),
			]);

			expect((await service.list('p-1', 'agent-1')).published).toEqual([
				{
					modelKey: CANDIDATE,
					decision: 'undone',
					userId: 'user-2',
					userName: 'Someone',
					at: '2026-01-04T00:00:00.000Z',
					comparisonId: COMPARISON_ID,
				},
			]);
		});

		describe('a dismissal and a later publish of the same model', () => {
			beforeEach(() => {
				comparisons.listByAgent.mockResolvedValue([triedComparison()]);
				publishHistory.listActivations.mockResolvedValue([
					activation('2026-01-01T10:00:00Z', 'openai/gpt-4o', 'c1'),
					activation('2026-01-03T00:00:00Z', 'openrouter/amazon/nova', 'c2'),
				]);
			});

			it('drops a dismissal that is older than the publish', async () => {
				dismissals.listByAgent.mockResolvedValue([dismissalRow()]);

				expect((await service.list('p-1', 'agent-1')).dismissals).toEqual([]);
			});

			it('keeps a dismissal that is newer than the publish', async () => {
				dismissals.listByAgent.mockResolvedValue([
					dismissalRow({ updatedAt: new Date('2026-01-04T00:00:00Z') }),
				]);

				expect((await service.list('p-1', 'agent-1')).dismissals).toHaveLength(1);
			});
		});

		it('drops a dismissal that the first publish of the agent supersedes', async () => {
			comparisons.listByAgent.mockResolvedValue([triedComparison()]);
			publishHistory.listActivations.mockResolvedValue([
				activation('2026-01-03T00:00:00Z', 'openrouter/amazon/nova', 'c2'),
				activation('2026-01-04T00:00:00Z', 'openai/gpt-4o', 'c1'),
			]);
			dismissals.listByAgent.mockResolvedValue([dismissalRow()]);

			expect((await service.list('p-1', 'agent-1')).dismissals).toEqual([]);
		});

		it('checks the agent first', async () => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(service.list('p-1', 'agent-1')).rejects.toThrow(NotFoundError);
			expect(dismissals.listByAgent).not.toHaveBeenCalled();
		});
	});

	describe('dismiss', () => {
		it('stores the baseline of the comparison', async () => {
			comparisons.find.mockResolvedValue(comparisonRow());

			await service.dismiss(user, 'p-1', 'agent-1', {
				comparisonId: COMPARISON_ID,
				modelKey: CANDIDATE,
			});

			expect(comparisons.find).toHaveBeenCalledWith('agent-1', COMPARISON_ID);
			expect(dismissals.upsert).toHaveBeenCalledWith({
				agentId: 'agent-1',
				baselineKey: BASELINE,
				modelKey: CANDIDATE,
				comparisonId: COMPARISON_ID,
				userId: 'user-1',
			});
		});

		it('refuses a model that is not a candidate of the comparison', async () => {
			comparisons.find.mockResolvedValue(comparisonRow());

			await expect(
				service.dismiss(user, 'p-1', 'agent-1', {
					comparisonId: COMPARISON_ID,
					modelKey: BASELINE,
				}),
			).rejects.toThrow('The model is not a candidate of this comparison.');
			expect(dismissals.upsert).not.toHaveBeenCalled();
		});

		it('answers 404 for an unknown comparison', async () => {
			comparisons.find.mockResolvedValue(null);

			await expect(
				service.dismiss(user, 'p-1', 'agent-1', {
					comparisonId: COMPARISON_ID,
					modelKey: CANDIDATE,
				}),
			).rejects.toThrow(NotFoundError);
			expect(dismissals.upsert).not.toHaveBeenCalled();
		});

		it('checks the agent first', async () => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(
				service.dismiss(user, 'p-1', 'agent-1', {
					comparisonId: COMPARISON_ID,
					modelKey: CANDIDATE,
				}),
			).rejects.toThrow(NotFoundError);
			expect(comparisons.find).not.toHaveBeenCalled();
		});
	});

	describe('undoDismissal', () => {
		it('removes the dismissal', async () => {
			await service.undoDismissal('p-1', 'agent-1', { baselineKey: BASELINE, modelKey: CANDIDATE });

			expect(dismissals.remove).toHaveBeenCalledWith('agent-1', BASELINE, CANDIDATE);
		});

		it('checks the agent first', async () => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(
				service.undoDismissal('p-1', 'agent-1', { baselineKey: BASELINE, modelKey: CANDIDATE }),
			).rejects.toThrow(NotFoundError);
			expect(dismissals.remove).not.toHaveBeenCalled();
		});
	});
});
