import {
	addInstanceAiEvalAgentUsage,
	instanceAiEvalAgentSubAgentUsageSchema,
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

describe('instanceAiEvalAgentSubAgentUsageSchema', () => {
	it('accepts a side call of a background sub-agent with its cost', () => {
		const entry = {
			agent: 'agent-2',
			agentName: 'Researcher',
			mode: 'background',
			task: 'title',
			model: 'anthropic/claude-haiku-5-5',
			usage: { inputTokens: 40, outputTokens: 6, costUsd: 0.001 },
			reportId: 'report-1',
		};

		expect(instanceAiEvalAgentSubAgentUsageSchema.parse(entry)).toEqual(entry);
	});

	it('refuses a mode other than delegated or background', () => {
		const entry = {
			agent: 'agent-2',
			agentName: 'Researcher',
			mode: 'inline',
			usage: { inputTokens: 1, outputTokens: 1 },
		};

		expect(instanceAiEvalAgentSubAgentUsageSchema.safeParse(entry).success).toBe(false);
	});
});

describe('instanceAiEvalAgentTurnTimingSchema', () => {
	it('accepts the usage of the sub-agents of the turn', () => {
		const timing = {
			startedAt: '2026-12-15T10:00:00.000Z',
			endMs: 1200,
			subAgentUsage: [
				{
					agent: 'agent-2',
					agentName: 'Researcher',
					mode: 'delegated',
					usage: { inputTokens: 1, outputTokens: 1 },
				},
			],
		};

		expect(instanceAiEvalAgentTurnTimingSchema.parse(timing)).toEqual(timing);
	});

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
