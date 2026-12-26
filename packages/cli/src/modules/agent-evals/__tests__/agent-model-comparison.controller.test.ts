import type {
	DismissModelDto,
	StartModelComparisonDto,
	UndoModelDismissalDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';
import { mock, type MockProxy } from 'vitest-mock-extended';

import type { ModelComparisonFlagGate } from '../model-comparison-flag-gate';
import { AgentModelComparisonController } from '../agent-model-comparison.controller';
import type { GoldCaseService } from '../gold-case/gold-case.service';
import type { QualityDecisionService } from '../quality-decisions/quality-decision.service';
import type { ModelComparisonPlanner } from '../model-comparison/comparison-planner.service';
import type { ModelComparisonService } from '../model-comparison/model-comparison.service';
import type { ModelComparisonRunner } from '../model-comparison/model-comparison-runner.service';
import type { QualityCheckScheduleService } from '../quality-check/quality-check-schedule.service';

vi.mock('../model-comparison-flag-gate', () => ({
	ModelComparisonFlagGate: class ModelComparisonFlagGate {},
}));
vi.mock('../quality-decisions/quality-decision.service', () => ({
	QualityDecisionService: class QualityDecisionService {},
}));
vi.mock('../gold-case/gold-case.service', () => ({ GoldCaseService: class GoldCaseService {} }));
vi.mock('../model-comparison/comparison-planner.service', () => ({
	ModelComparisonPlanner: class ModelComparisonPlanner {},
}));
vi.mock('../model-comparison/model-comparison.service', () => ({
	ModelComparisonService: class ModelComparisonService {},
}));
vi.mock('../model-comparison/model-comparison-runner.service', () => ({
	ModelComparisonRunner: class ModelComparisonRunner {},
}));
vi.mock('../quality-check/quality-check-schedule.service', () => ({
	QualityCheckScheduleService: class QualityCheckScheduleService {},
}));

describe('AgentModelComparisonController', () => {
	const user = mock<User>({ id: 'user-1' });
	let goldCases: MockProxy<GoldCaseService>;
	let flagGate: MockProxy<ModelComparisonFlagGate>;
	let comparisons: MockProxy<ModelComparisonService>;
	let runner: MockProxy<ModelComparisonRunner>;
	let planner: MockProxy<ModelComparisonPlanner>;
	let checks: MockProxy<QualityCheckScheduleService>;
	let decisions: MockProxy<QualityDecisionService>;
	let controller: AgentModelComparisonController;

	function makeReq<P extends Record<string, unknown>>(params: P): AuthenticatedRequest<P> {
		return { user, params, body: {} } as unknown as AuthenticatedRequest<P>;
	}

	const agentReq = () => makeReq({ projectId: 'p-1', agentId: 'a-1' });
	const comparisonReq = () => makeReq({ projectId: 'p-1', agentId: 'a-1', comparisonId: 'cmp-1' });
	const payload = { models: [{ model: 'openai/gpt-4o', credential: 'c1' }] };

	beforeEach(() => {
		goldCases = mock<GoldCaseService>();
		flagGate = mock<ModelComparisonFlagGate>();
		flagGate.assertEnabled.mockResolvedValue(undefined);
		comparisons = mock<ModelComparisonService>();
		runner = mock<ModelComparisonRunner>();
		planner = mock<ModelComparisonPlanner>();
		checks = mock<QualityCheckScheduleService>();
		decisions = mock<QualityDecisionService>();
		controller = new AgentModelComparisonController(
			goldCases,
			flagGate,
			comparisons,
			runner,
			planner,
			checks,
			decisions,
		);
	});

	describe('route access scopes', () => {
		const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
			AgentModelComparisonController as never,
		);
		// Reads, and the estimate, on agent:read. Starting a comparison spends model credits, so it is
		// agent:execute. Cancelling and removing act on a comparison that someone else started.
		const expectedScopes = {
			setGoldCaseState: 'agent:update',
			setGoldCaseGoal: 'agent:update',
			refreshGoldCaseMessages: 'agent:update',
			listGoldCases: 'agent:read',
			estimateModelComparison: 'agent:read',
			startModelComparison: 'agent:execute',
			replayModelComparison: 'agent:execute',
			listModelComparisons: 'agent:read',
			getModelComparison: 'agent:read',
			cancelModelComparison: 'agent:update',
			deleteModelComparison: 'agent:update',
			getQualityCheckSchedule: 'agent:read',
			// A schedule changes the agent. The service checks `agent:execute` on the user who saves it.
			saveQualityCheckSchedule: 'agent:update',
			deleteQualityCheckSchedule: 'agent:update',
			listQualityDecisions: 'agent:read',
			dismissModel: 'agent:update',
			undoModelDismissal: 'agent:update',
		} as const;

		it.each(Object.entries(expectedScopes))('%s uses %s', (handlerName, scope) => {
			const access = metadata.routes.get(handlerName)?.accessScope;
			expect(access?.scope).toBe(scope);
			expect(access?.globalOnly).toBe(false);
		});

		it('pins an expected scope for every registered handler', () => {
			expect(Array.from(metadata.routes.keys()).sort()).toEqual(Object.keys(expectedScopes).sort());
		});
	});

	describe('gold cases', () => {
		it('passes the session and the state to the service', async () => {
			goldCases.setState.mockResolvedValue({ state: 'gold' });

			const result = await controller.setGoldCaseState(
				makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
				undefined,
				{ state: 'gold' },
			);

			expect(result).toEqual({ state: 'gold' });
			expect(flagGate.assertEnabled).toHaveBeenCalledWith(user);
			expect(goldCases.setState).toHaveBeenCalledWith(user, 'p-1', 'a-1', 't-1', 'gold');
		});

		it('saves the goal of a gold case', async () => {
			goldCases.setGoal.mockResolvedValue({ goal: 'x' });

			const result = await controller.setGoldCaseGoal(
				makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
				undefined,
				{ goal: 'x' },
			);

			expect(result).toEqual({ goal: 'x' });
			expect(goldCases.setGoal).toHaveBeenCalledWith(user, 'p-1', 'a-1', 't-1', 'x');
		});

		it('refreshes the messages of a gold case', async () => {
			goldCases.refreshMessages.mockResolvedValue({ refreshed: true });

			const result = await controller.refreshGoldCaseMessages(
				makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
			);

			expect(result).toEqual({ refreshed: true });
			expect(flagGate.assertEnabled).toHaveBeenCalledWith(user);
			expect(goldCases.refreshMessages).toHaveBeenCalledWith(user, 'p-1', 'a-1', 't-1');
		});

		it('lists the gold cases of the agent', async () => {
			goldCases.list.mockResolvedValue([]);

			expect(await controller.listGoldCases(agentReq())).toEqual([]);
			expect(goldCases.list).toHaveBeenCalledWith(user, 'p-1', 'a-1');
		});
	});

	describe('model comparisons', () => {
		it('estimates a comparison without finding goals', async () => {
			planner.plan.mockResolvedValue({
				baseline: { model: 'm', credential: 'c' },
				candidates: [],
				repeats: 3,
				cases: [{ goldCaseId: 'g1' }, { goldCaseId: 'g2' }] as never,
				skipped: [{ goldCaseId: 'g3', threadId: 't3', caseTitle: 'Case 3', reason: 'No goal.' }],
				totalRuns: 12,
				estimatedCostUsd: 1.5,
				safeTestingEnabled: true,
			});

			const result = await controller.estimateModelComparison(
				agentReq(),
				undefined,
				payload as StartModelComparisonDto,
			);

			expect(planner.plan).toHaveBeenCalledWith(user, 'p-1', 'a-1', payload, {
				resolveGoals: false,
			});
			expect(result).toEqual({
				cases: 2,
				runs: 12,
				estimatedCostUsd: 1.5,
				skipped: [{ goldCaseId: 'g3', threadId: 't3', caseTitle: 'Case 3', reason: 'No goal.' }],
			});
		});

		it('starts a comparison and answers 202 with its id', async () => {
			runner.start.mockResolvedValue({ id: 'cmp-1' });
			const res = mock<Response>();

			const result = await controller.startModelComparison(
				agentReq(),
				res,
				payload as StartModelComparisonDto,
			);

			expect(res.status).toHaveBeenCalledWith(202);
			expect(result).toEqual({ id: 'cmp-1' });
			expect(runner.start).toHaveBeenCalledWith(user, 'p-1', 'a-1', payload);
		});

		it('replays a comparison with a 202 and hands the examples to the runner', async () => {
			runner.replay.mockResolvedValue({ id: 'cmp-1' });
			const res = mock<Response>();

			const result = await controller.replayModelComparison(comparisonReq(), res, {
				goldCaseIds: ['g1'],
			});

			expect(res.status).toHaveBeenCalledWith(202);
			expect(result).toEqual({ id: 'cmp-1' });
			expect(runner.replay).toHaveBeenCalledWith(user, 'p-1', 'a-1', 'cmp-1', {
				goldCaseIds: ['g1'],
			});
		});

		it('lists the comparisons of the agent', async () => {
			comparisons.list.mockResolvedValue([]);

			expect(await controller.listModelComparisons(agentReq())).toEqual([]);
			expect(comparisons.list).toHaveBeenCalledWith('p-1', 'a-1');
		});

		it('returns the report of a comparison', async () => {
			comparisons.get.mockResolvedValue({ id: 'cmp-1' } as never);

			expect(await controller.getModelComparison(comparisonReq())).toEqual({ id: 'cmp-1' });
			expect(comparisons.get).toHaveBeenCalledWith(user, 'p-1', 'a-1', 'cmp-1');
		});

		it('does not hide a comparison that is not found', async () => {
			comparisons.get.mockRejectedValue(new NotFoundError('Comparison not found'));

			await expect(controller.getModelComparison(comparisonReq())).rejects.toThrow(NotFoundError);
		});

		it('cancels a comparison', async () => {
			comparisons.cancel.mockResolvedValue(true);

			expect(await controller.cancelModelComparison(comparisonReq())).toEqual({ cancelled: true });
			expect(comparisons.cancel).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
		});

		it('removes a comparison', async () => {
			comparisons.remove.mockResolvedValue();

			expect(await controller.deleteModelComparison(comparisonReq())).toEqual({ success: true });
			expect(comparisons.remove).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
		});
	});

	describe('quality decisions', () => {
		const dismissPayload = {
			comparisonId: '11111111-1111-4111-8111-111111111111',
			modelKey: 'openrouter/amazon/nova@c2',
		} as DismissModelDto;
		const undoQuery = {
			baselineKey: 'openai/gpt-4o@c1',
			modelKey: 'openrouter/amazon/nova@c2',
		} as UndoModelDismissalDto;

		it('lists the decisions of the agent', async () => {
			decisions.list.mockResolvedValue({ published: [], dismissals: [] });

			expect(await controller.listQualityDecisions(agentReq())).toEqual({
				published: [],
				dismissals: [],
			});
			expect(flagGate.assertEnabled).toHaveBeenCalledWith(user);
			expect(decisions.list).toHaveBeenCalledWith('p-1', 'a-1');
		});

		it('dismisses a model', async () => {
			decisions.dismiss.mockResolvedValue();

			const result = await controller.dismissModel(agentReq(), undefined, dismissPayload);

			expect(result).toEqual({ success: true });
			expect(flagGate.assertEnabled).toHaveBeenCalledWith(user);
			expect(decisions.dismiss).toHaveBeenCalledWith(user, 'p-1', 'a-1', dismissPayload);
		});

		it('undoes a dismissal with the keys of the query unchanged and answers 204', async () => {
			decisions.undoDismissal.mockResolvedValue();
			const res = mock<Response>();
			res.status.mockReturnValue(res);

			await controller.undoModelDismissal(agentReq(), res, undoQuery);

			expect(flagGate.assertEnabled).toHaveBeenCalledWith(user);
			expect(decisions.undoDismissal).toHaveBeenCalledWith('p-1', 'a-1', {
				baselineKey: 'openai/gpt-4o@c1',
				modelKey: 'openrouter/amazon/nova@c2',
			});
			expect(res.status).toHaveBeenCalledWith(204);
			expect(res.end).toHaveBeenCalled();
		});
	});

	describe('the flag gate', () => {
		// A flag-off user must not reach any service.
		const handlers: Array<[string, () => Promise<unknown>]> = [
			[
				'setGoldCaseState',
				async () =>
					await controller.setGoldCaseState(
						makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
						undefined,
						{ state: 'gold' },
					),
			],
			[
				'setGoldCaseGoal',
				async () =>
					await controller.setGoldCaseGoal(
						makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
						undefined,
						{ goal: 'x' },
					),
			],
			[
				'refreshGoldCaseMessages',
				async () =>
					await controller.refreshGoldCaseMessages(
						makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
					),
			],
			['listGoldCases', async () => await controller.listGoldCases(agentReq())],
			[
				'estimateModelComparison',
				async () =>
					await controller.estimateModelComparison(
						agentReq(),
						undefined,
						payload as StartModelComparisonDto,
					),
			],
			[
				'startModelComparison',
				async () =>
					await controller.startModelComparison(
						agentReq(),
						mock<Response>(),
						payload as StartModelComparisonDto,
					),
			],
			[
				'replayModelComparison',
				async () =>
					await controller.replayModelComparison(comparisonReq(), mock<Response>(), {
						goldCaseIds: [],
					}),
			],
			['listModelComparisons', async () => await controller.listModelComparisons(agentReq())],
			['getModelComparison', async () => await controller.getModelComparison(comparisonReq())],
			[
				'cancelModelComparison',
				async () => await controller.cancelModelComparison(comparisonReq()),
			],
			[
				'deleteModelComparison',
				async () => await controller.deleteModelComparison(comparisonReq()),
			],
			['getQualityCheckSchedule', async () => await controller.getQualityCheckSchedule(agentReq())],
			[
				'saveQualityCheckSchedule',
				async () =>
					await controller.saveQualityCheckSchedule(agentReq(), undefined, {
						cadence: 'weekly',
						spendCapUsd: 5,
					}),
			],
			[
				'deleteQualityCheckSchedule',
				async () => await controller.deleteQualityCheckSchedule(agentReq()),
			],
			['listQualityDecisions', async () => await controller.listQualityDecisions(agentReq())],
			[
				'dismissModel',
				async () =>
					await controller.dismissModel(agentReq(), undefined, {
						comparisonId: '11111111-1111-4111-8111-111111111111',
						modelKey: 'm@c',
					} as DismissModelDto),
			],
			[
				'undoModelDismissal',
				async () =>
					await controller.undoModelDismissal(agentReq(), mock<Response>(), {
						baselineKey: 'b@c',
						modelKey: 'm@c',
					} as UndoModelDismissalDto),
			],
		];

		it.each(handlers)('%s does not reach a service when the flag is off', async (_name, call) => {
			flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));

			await expect(call()).rejects.toThrow(NotFoundError);
			expect(goldCases.setState).not.toHaveBeenCalled();
			expect(goldCases.setGoal).not.toHaveBeenCalled();
			expect(goldCases.list).not.toHaveBeenCalled();
			expect(planner.plan).not.toHaveBeenCalled();
			expect(runner.start).not.toHaveBeenCalled();
			expect(runner.replay).not.toHaveBeenCalled();
			expect(comparisons.cancel).not.toHaveBeenCalled();
			expect(comparisons.list).not.toHaveBeenCalled();
			expect(comparisons.get).not.toHaveBeenCalled();
			expect(comparisons.remove).not.toHaveBeenCalled();
			expect(checks.get).not.toHaveBeenCalled();
			expect(checks.save).not.toHaveBeenCalled();
			expect(checks.remove).not.toHaveBeenCalled();
			expect(decisions.list).not.toHaveBeenCalled();
			expect(decisions.dismiss).not.toHaveBeenCalled();
			expect(decisions.undoDismissal).not.toHaveBeenCalled();
		});
	});

	describe('quality check schedule', () => {
		it('reads the schedule of the agent', async () => {
			checks.get.mockResolvedValue(null);

			expect(await controller.getQualityCheckSchedule(agentReq())).toBeNull();
			expect(checks.get).toHaveBeenCalledWith('p-1', 'a-1');
		});

		it('saves the schedule as the caller', async () => {
			const body = { cadence: 'monthly' as const, spendCapUsd: 7 };

			await controller.saveQualityCheckSchedule(agentReq(), undefined, body);

			expect(checks.save).toHaveBeenCalledWith(user, 'p-1', 'a-1', body);
		});

		it('removes the schedule', async () => {
			expect(await controller.deleteQualityCheckSchedule(agentReq())).toEqual({ success: true });
			expect(checks.remove).toHaveBeenCalledWith('p-1', 'a-1');
		});
	});
});
