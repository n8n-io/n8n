import { AgentEvent, type AgentEventData, type AgentEventHandler } from '@n8n/agents';

import { evalAgentUsageOf, startAgentTurnClock } from '../agent-turn-clock';

/** An Agent stand-in that forwards emitted events to its `on` handlers. */
function eventSource() {
	const handlers = new Map<AgentEvent, AgentEventHandler[]>();
	return {
		on(event: AgentEvent, handler: AgentEventHandler) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		emit(data: AgentEventData) {
			for (const handler of handlers.get(data.type) ?? []) handler(data);
		},
	};
}

const toolStart: AgentEventData = {
	type: AgentEvent.ToolExecutionStart,
	toolCallId: 'tc-1',
	toolName: 'Slack_Tool',
	args: {},
};

describe('startAgentTurnClock', () => {
	let now: number;
	const clock = () => now;

	beforeEach(() => {
		now = Date.parse('2026-12-15T10:00:00.000Z');
	});

	it('times the turn from its start to its end', () => {
		const turn = startAgentTurnClock(eventSource(), clock);
		now += 1200;

		expect(turn.finish()).toEqual({ startedAt: '2026-12-15T10:00:00.000Z', endMs: 1200 });
	});

	it('records when the first tool call started, and only the first', () => {
		const agent = eventSource();
		const turn = startAgentTurnClock(agent, clock);
		now += 300;
		agent.emit(toolStart);
		now += 200;
		agent.emit({ ...toolStart, toolCallId: 'tc-2' });
		now += 700;

		expect(turn.finish()).toMatchObject({ firstToolCallMs: 300, endMs: 1200 });
	});

	it('records the first token, and only the first', () => {
		const turn = startAgentTurnClock(eventSource(), clock);
		now += 150;
		turn.markFirstToken();
		now += 50;
		turn.markFirstToken();
		now += 800;

		expect(turn.finish()).toMatchObject({ firstTokenMs: 150, endMs: 1000 });
	});

	it('ignores tool calls after the turn finished', () => {
		const agent = eventSource();
		const turn = startAgentTurnClock(agent, clock);
		now += 100;
		const timing = turn.finish();
		agent.emit(toolStart);

		expect(timing).not.toHaveProperty('firstToolCallMs');
		expect(turn.finish()).not.toHaveProperty('firstToolCallMs');
	});

	it('adds the turn usage when there is one', () => {
		const turn = startAgentTurnClock(eventSource(), clock);
		const usage = { inputTokens: 10, outputTokens: 2 };

		expect(turn.finish(usage)).toMatchObject({ usage });
	});
});

describe('evalAgentUsageOf', () => {
	it('maps the runtime token usage, cache split, reasoning and cost', () => {
		expect(
			evalAgentUsageOf({
				promptTokens: 100,
				completionTokens: 40,
				totalTokens: 140,
				cost: 0.0021,
				inputTokenDetails: { noCache: 30, cacheRead: 60, cacheWrite: 10 },
				outputTokenDetails: { reasoning: 5 },
			}),
		).toEqual({
			inputTokens: 100,
			outputTokens: 40,
			cacheReadTokens: 60,
			cacheWriteTokens: 10,
			reasoningTokens: 5,
			costUsd: 0.0021,
		});
	});

	it('leaves out the fields the runtime did not report', () => {
		expect(evalAgentUsageOf({ promptTokens: 1, completionTokens: 2, totalTokens: 3 })).toEqual({
			inputTokens: 1,
			outputTokens: 2,
		});
	});

	it('returns undefined when the runtime reported no usage', () => {
		expect(evalAgentUsageOf(undefined)).toBeUndefined();
	});
});
