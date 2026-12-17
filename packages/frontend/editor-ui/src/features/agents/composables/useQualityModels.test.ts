import type { ModelComparisonReport, ModelComparisonSummary } from '@n8n/api-types';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, effectScope, reactive, ref } from 'vue';

import { useQualityModels } from './useQualityModels';

const NOW_KEY = 'openai/gpt-4o@c1';
const TRIED_KEY = 'anthropic/claude-sonnet-4@c2';

const state = vi.hoisted(() => ({
	summaries: [] as unknown[],
	reports: {} as Record<string, unknown>,
}));

const comparisons = vi.hoisted(() => ({
	list: vi.fn(),
	load: vi.fn(),
	start: vi.fn(),
	cancel: vi.fn(),
	remove: vi.fn(),
}));
const goldCases = vi.hoisted(() => ({ load: vi.fn(), goldCases: [{ id: 'g1' }, { id: 'g2' }] }));
const showError = vi.hoisted(() => vi.fn());
const startPolling = vi.hoisted(() => vi.fn());

vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => ({
		get summaries() {
			return state.summaries;
		},
		get reports() {
			return state.reports;
		},
		...comparisons,
	}),
}));
vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => goldCases,
}));
vi.mock('@/features/agents/agentSessions.store', () => ({
	useAgentSessionsStore: () => ({ getThreadDetail: vi.fn() }),
}));
const credentials = vi.hoisted(() => ({ byProvider: {} as Record<string, string> }));
vi.mock('@/features/agents/composables/useModelCatalog', () => ({
	useModelCatalog: () => ({
		ensureLoaded: vi.fn(),
		getModelsForPicker: () => ({}),
		isLoading: ref(false),
	}),
}));
vi.mock('@/features/agents/composables/useAgentModelCredentials', () => ({
	useAgentModelCredentials: () => ({
		credentialsByProvider: computed(() => credentials.byProvider),
		selectCredential: vi.fn(),
	}),
}));
vi.mock('@/features/agents/composables/useComparisonRunTiles', () => ({
	useComparisonRunTiles: () => ({ tiles: ref([]), settled: ref(false) }),
}));
vi.mock('@/features/agents/composables/useComparisonPolling', () => ({
	useComparisonPolling: () => ({ start: startPolling, stop: vi.fn() }),
}));
vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => ({ currentUserId: 'user-1' }) }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));
vi.mock('@n8n/i18n', () => ({ useI18n: () => ({ baseText: (key: string) => key }) }));

const summary = (
	id: string,
	overrides: Partial<ModelComparisonSummary> = {},
): ModelComparisonSummary => ({
	id,
	status: 'completed',
	createdAt: '2026-12-10T10:00:00Z',
	baselineModelKey: NOW_KEY,
	modelKeys: [TRIED_KEY],
	repeats: 1,
	totalRuns: 4,
	finishedRuns: 4,
	...overrides,
});

const aggregate = (modelKey: string, isBaseline: boolean, achieved: number, cost: number) => ({
	modelKey,
	model: modelKey.split('@')[0],
	isBaseline,
	runs: 4,
	achieved,
	meanCostUsd: cost,
	meanLatencyMs: 4000,
});

const report = (
	id: string,
	overrides: Partial<ModelComparisonReport> = {},
): ModelComparisonReport =>
	({
		id,
		status: 'completed',
		error: null,
		models: [aggregate(NOW_KEY, true, 3, 0.2), aggregate(TRIED_KEY, false, 4, 0.05)],
		cases: [],
		...overrides,
	}) as unknown as ModelComparisonReport;

function setup(currentModelKey: string | undefined = NOW_KEY) {
	const scope = effectScope();
	const model = ref(currentModelKey);
	const result = scope.run(() =>
		useQualityModels({
			projectId: () => 'project-1',
			agentId: () => 'agent-1',
			currentModelKey: () => model.value,
		}),
	);
	if (!result) throw new Error('setup failed');
	return { ...result, scope, model };
}

describe('useQualityModels', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.summaries = [];
		state.reports = reactive({}) as Record<string, unknown>;
		comparisons.list.mockResolvedValue(undefined);
		comparisons.load.mockImplementation(async (_p: string, _a: string, id: string) => {
			return state.reports[id];
		});
		comparisons.start.mockResolvedValue({ id: 'new' });
		comparisons.cancel.mockResolvedValue(true);
		comparisons.remove.mockResolvedValue(undefined);
		goldCases.load.mockResolvedValue(undefined);
		credentials.byProvider = {};
	});

	it('makes a row for each model that was tried alone on the model of now, with its numbers', async () => {
		state.summaries = [summary('cmp-1')];
		state.reports = { 'cmp-1': report('cmp-1') };

		const { tried, nowNumbers, exampleCount, scope } = setup();
		await flushPromises();

		expect(goldCases.load).toHaveBeenCalledWith('project-1', 'agent-1');
		expect(exampleCount.value).toBe(2);
		expect(tried.value).toHaveLength(1);
		expect(tried.value[0]).toMatchObject({
			modelKey: TRIED_KEY,
			comparisonId: 'cmp-1',
			status: 'completed',
			hasResult: true,
			numbers: { reached: 4, total: 4, costUsd: 0.05, durationMs: 4000 },
			baselineNumbers: { reached: 3, total: 4, costUsd: 0.2, durationMs: 4000 },
		});
		// The model of now takes its numbers from the baseline of that comparison.
		expect(nowNumbers.value).toEqual({ reached: 3, total: 4, costUsd: 0.2, durationMs: 4000 });
		scope.stop();
	});

	it('keeps a row that has a result when the cost of its model is unknown', async () => {
		state.summaries = [summary('cmp-1')];
		state.reports = {
			'cmp-1': report('cmp-1', {
				models: [
					aggregate(NOW_KEY, true, 3, 0.2),
					{ ...aggregate(TRIED_KEY, false, 4, 0.05), meanCostUsd: null },
				] as never,
			}),
		};

		const { tried, scope } = setup();
		await flushPromises();

		expect(tried.value[0]).toMatchObject({
			hasResult: true,
			numbers: { reached: 4, total: 4, costUsd: null, durationMs: 4000 },
		});
		scope.stop();
	});

	it('leaves out the comparisons of another model of now', async () => {
		state.summaries = [summary('old', { baselineModelKey: 'openai/gpt-4@c1' })];
		state.reports = { old: report('old') };

		const { tried, scope } = setup();
		await flushPromises();

		expect(tried.value).toEqual([]);
		scope.stop();
	});

	it('has no row for a comparison that has no result yet, and does not make up numbers', async () => {
		state.summaries = [summary('cmp-1', { status: 'running' })];
		state.reports = { 'cmp-1': report('cmp-1', { status: 'running', models: [] }) };

		const { tried, nowNumbers, scope } = setup();
		await flushPromises();

		expect(tried.value[0]).toMatchObject({ status: 'running', hasResult: false, numbers: null });
		expect(nowNumbers.value).toBeNull();
		scope.stop();
	});

	it('starts a comparison of one model with one repeat, then reads the comparisons again', async () => {
		const { tryModel, scope } = setup();
		await flushPromises();
		comparisons.list.mockClear();

		await tryModel(TRIED_KEY);

		expect(comparisons.start).toHaveBeenCalledWith('project-1', 'agent-1', {
			models: [{ model: 'anthropic/claude-sonnet-4', credential: 'c2' }],
			repeats: 1,
		});
		expect(comparisons.list).toHaveBeenCalledTimes(1);
		scope.stop();
	});

	it('starts the model that the builder picked, with the credential of its provider', async () => {
		credentials.byProvider = { anthropic: 'c2' };
		const { tryPicked, scope } = setup();
		await flushPromises();

		await tryPicked('anthropic', 'claude-sonnet-4');

		expect(comparisons.start).toHaveBeenCalledWith('project-1', 'agent-1', {
			models: [{ model: 'anthropic/claude-sonnet-4', credential: 'c2' }],
			repeats: 1,
		});
		scope.stop();
	});

	it('tells the user when the picked model has no credential, and starts nothing', async () => {
		const { tryPicked, scope } = setup();
		await flushPromises();

		await tryPicked('anthropic', 'claude-sonnet-4');

		expect(comparisons.start).not.toHaveBeenCalled();
		expect(showError).toHaveBeenCalledTimes(1);
		scope.stop();
	});

	it('starts nothing for a model key without a credential', async () => {
		const { tryModel, scope } = setup();
		await flushPromises();

		await tryModel('anthropic/claude-sonnet-4');

		expect(comparisons.start).not.toHaveBeenCalled();
		scope.stop();
	});

	it('tells the user when the server refuses to start, and lets the next try go', async () => {
		comparisons.start.mockRejectedValueOnce(new Error('A comparison is running'));
		const { tryModel, starting, scope } = setup();
		await flushPromises();

		await tryModel(TRIED_KEY);

		expect(showError).toHaveBeenCalledWith(expect.any(Error), 'agentQuality.models.startError');
		expect(starting.value).toBe(false);

		await tryModel(TRIED_KEY);
		expect(comparisons.start).toHaveBeenCalledTimes(2);
		scope.stop();
	});

	it('stops a running comparison before it removes it', async () => {
		state.summaries = [summary('cmp-1', { status: 'running' })];
		state.reports = { 'cmp-1': report('cmp-1', { status: 'running' }) };
		const { remove, scope } = setup();
		await flushPromises();

		await remove(TRIED_KEY);

		expect(comparisons.cancel).toHaveBeenCalledWith('project-1', 'agent-1', 'cmp-1');
		expect(comparisons.remove).toHaveBeenCalledWith('project-1', 'agent-1', 'cmp-1');
		scope.stop();
	});

	it('removes a finished comparison without a stop request', async () => {
		state.summaries = [summary('cmp-1')];
		state.reports = { 'cmp-1': report('cmp-1') };
		const { remove, scope } = setup();
		await flushPromises();

		await remove(TRIED_KEY);

		expect(comparisons.cancel).not.toHaveBeenCalled();
		expect(comparisons.remove).toHaveBeenCalledTimes(1);
		scope.stop();
	});

	it('reads the rows again when the model of now changes, without loading the examples again', async () => {
		const { model, scope } = setup();
		await flushPromises();
		comparisons.list.mockClear();
		goldCases.load.mockClear();

		model.value = 'openai/gpt-4.1@c1';
		await flushPromises();

		expect(comparisons.list).toHaveBeenCalledTimes(1);
		expect(goldCases.load).not.toHaveBeenCalled();
		scope.stop();
	});

	it('keeps the rows of the newest read when an older read ends after it', async () => {
		const { model, tried, scope } = setup();
		await flushPromises();

		let endOlder: () => void = () => {};
		let endNewer: () => void = () => {};
		comparisons.list
			.mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						endOlder = () => {
							state.summaries = [];
							resolve();
						};
					}),
			)
			.mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						endNewer = () => {
							state.summaries = [summary('cmp-1')];
							resolve();
						};
					}),
			);
		state.reports = { 'cmp-1': report('cmp-1') };

		model.value = 'openai/gpt-4.1@c1';
		await flushPromises();
		model.value = NOW_KEY;
		await flushPromises();

		endNewer();
		await flushPromises();
		expect(tried.value).toHaveLength(1);

		endOlder();
		await flushPromises();
		expect(tried.value).toHaveLength(1);
		scope.stop();
	});

	it('makes no row when the read ends after the scope is gone', async () => {
		let end: () => void = () => {};
		comparisons.list.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					end = () => {
						state.summaries = [summary('cmp-1')];
						resolve();
					};
				}),
		);
		state.reports = { 'cmp-1': report('cmp-1') };
		const { scope } = setup();
		await flushPromises();

		scope.stop();
		end();
		await flushPromises();

		expect(startPolling).not.toHaveBeenCalled();
	});
});
