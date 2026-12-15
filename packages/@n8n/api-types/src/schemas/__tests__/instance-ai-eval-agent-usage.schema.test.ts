import {
	addInstanceAiEvalAgentUsage,
	instanceAiEvalAgentTurnTimingSchema,
	instanceAiEvalAgentUsageSchema,
} from '../instance-ai-eval-agent-usage.schema';

describe('instanceAiEvalAgentUsageSchema', () => {
	it('accepts the token counts with the optional cache, reasoning and cost fields', () => {
		const usage = {
			inputTokens: 100,
			outputTokens: 40,
			cacheReadTokens: 60,
			cacheWriteTokens: 10,
			reasoningTokens: 5,
			costUsd: 0.002,
		};

		expect(instanceAiEvalAgentUsageSchema.parse(usage)).toEqual(usage);
	});

	it('refuses usage without input and output tokens', () => {
		expect(instanceAiEvalAgentUsageSchema.safeParse({ costUsd: 1 }).success).toBe(false);
	});
});

describe('instanceAiEvalAgentTurnTimingSchema', () => {
	it('accepts a turn with only its start and end', () => {
		const timing = { startedAt: '2026-12-15T10:00:00.000Z', endMs: 1200 };

		expect(instanceAiEvalAgentTurnTimingSchema.parse(timing)).toEqual(timing);
	});

	it('refuses a negative duration', () => {
		const timing = { startedAt: '2026-12-15T10:00:00.000Z', endMs: -1 };

		expect(instanceAiEvalAgentTurnTimingSchema.safeParse(timing).success).toBe(false);
	});
});

describe('addInstanceAiEvalAgentUsage', () => {
	it('adds every count and the cost', () => {
		const total = addInstanceAiEvalAgentUsage(
			{
				inputTokens: 100,
				outputTokens: 40,
				cacheReadTokens: 60,
				cacheWriteTokens: 8,
				costUsd: 0.25,
			},
			{
				inputTokens: 10,
				outputTokens: 4,
				cacheReadTokens: 6,
				cacheWriteTokens: 3,
				reasoningTokens: 2,
				costUsd: 0.5,
			},
		);

		expect(total).toEqual({
			inputTokens: 110,
			outputTokens: 44,
			cacheReadTokens: 66,
			cacheWriteTokens: 11,
			reasoningTokens: 2,
			costUsd: 0.75,
		});
	});

	it('leaves out the cost when one side has no price', () => {
		const total = addInstanceAiEvalAgentUsage(
			{ inputTokens: 1, outputTokens: 1, costUsd: 0.25 },
			{ inputTokens: 1, outputTokens: 1 },
		);

		expect(total).not.toHaveProperty('costUsd');
	});

	it('returns the other side when one side is absent', () => {
		const usage = { inputTokens: 1, outputTokens: 2, costUsd: 0.1 };

		expect(addInstanceAiEvalAgentUsage(undefined, usage)).toEqual(usage);
		expect(addInstanceAiEvalAgentUsage(usage, undefined)).toEqual(usage);
		expect(addInstanceAiEvalAgentUsage(undefined, undefined)).toBeUndefined();
	});
});
