import {
	GOLD_CASE_GOAL_MAX_LENGTH,
	GoldCaseGoalDto,
	MODEL_COMPARISON_MAX_MODELS,
	MODEL_COMPARISON_MAX_REPEATS,
	MODEL_COMPARISON_MAX_RUNS,
	MODEL_COMPARISON_MIN_REPEATS,
	SaveQualityCheckScheduleDto,
	StartModelComparisonDto,
} from '../agent-model-comparison.schema';

const MODEL = { model: 'openai/gpt-4o', credential: 'cred-1' };

const caseIds = (count: number) =>
	Array.from(
		{ length: count },
		(_, index) => `0190a0b0-0000-7000-8000-${String(index).padStart(12, '0')}`,
	);

const models = (count: number) =>
	Array.from({ length: count }, (_, index) => ({ ...MODEL, model: `openai/model-${index}` }));

describe('StartModelComparisonDto', () => {
	it('accepts a request at the limits', () => {
		const result = StartModelComparisonDto.safeParse({
			models: models(MODEL_COMPARISON_MAX_MODELS),
			repeats: MODEL_COMPARISON_MAX_REPEATS,
			goldCaseIds: caseIds(MODEL_COMPARISON_MAX_RUNS),
		});
		expect(result.success).toBe(true);
	});

	it('rejects too many models', () => {
		expect(
			StartModelComparisonDto.safeParse({ models: models(MODEL_COMPARISON_MAX_MODELS + 1) })
				.success,
		).toBe(false);
	});

	it('rejects too many gold cases', () => {
		expect(
			StartModelComparisonDto.safeParse({
				models: [MODEL],
				goldCaseIds: caseIds(MODEL_COMPARISON_MAX_RUNS + 1),
			}).success,
		).toBe(false);
	});

	it.each([MODEL_COMPARISON_MIN_REPEATS - 1, MODEL_COMPARISON_MAX_REPEATS + 1, 2.5])(
		'rejects %s repeats',
		(repeats) => {
			expect(StartModelComparisonDto.safeParse({ models: [MODEL], repeats }).success).toBe(false);
		},
	);

	it('rejects a gold case id that is not a UUID', () => {
		expect(
			StartModelComparisonDto.safeParse({ models: [MODEL], goldCaseIds: ['case-1'] }).success,
		).toBe(false);
	});

	it.each([
		['model', { ...MODEL, model: 'm'.repeat(256) }],
		['credential', { ...MODEL, credential: 'c'.repeat(65) }],
	])('rejects a %s name that is too long', (_field, model) => {
		expect(StartModelComparisonDto.safeParse({ models: [model] }).success).toBe(false);
	});
});

describe('SaveQualityCheckScheduleDto', () => {
	it.each([
		[{ cadence: 'weekly', spendCapUsd: 5 }, true],
		[{ cadence: 'monthly', spendCapUsd: 100 }, true],
		[{ cadence: 'disabled', spendCapUsd: 1 }, true],
		[{ cadence: 'daily', spendCapUsd: 5 }, false],
		[{ cadence: 'weekly', spendCapUsd: 0 }, false],
		[{ cadence: 'weekly', spendCapUsd: 100.01 }, false],
		[{ cadence: 'weekly' }, false],
	])('validates %j as %s', (input, ok) => {
		expect(SaveQualityCheckScheduleDto.safeParse(input).success).toBe(ok);
	});
});

describe('GoldCaseGoalDto', () => {
	it('trims the goal', () => {
		expect(GoldCaseGoalDto.safeParse({ goal: '  x  ' })).toMatchObject({
			success: true,
			data: { goal: 'x' },
		});
	});

	it.each([
		['an empty goal', ''],
		['a goal of spaces', '   '],
		['a goal over the limit', 'x'.repeat(GOLD_CASE_GOAL_MAX_LENGTH + 1)],
	])('rejects %s', (_name, goal) => {
		expect(GoldCaseGoalDto.safeParse({ goal }).success).toBe(false);
	});
});
