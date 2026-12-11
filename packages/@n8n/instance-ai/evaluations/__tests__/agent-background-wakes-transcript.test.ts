import type { InstanceAiEvalAgentExecutionResult } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { singleTurnTranscript } from '../harness/agent-conversation';

function call(tool: string): InstanceAiEvalAgentExecutionResult['toolCalls'][number] {
	return { tool, kind: 'other', input: {}, output: {}, mocked: false, interceptedRequests: [] };
}

function result(
	overrides: Partial<InstanceAiEvalAgentExecutionResult>,
): InstanceAiEvalAgentExecutionResult {
	return {
		runId: 'run-1',
		success: true,
		errors: [],
		finalText: '',
		toolCalls: [],
		modelTurns: [],
		seed: {
			openingMessage: 'Research the EV market',
			globalContext: '',
			toolHints: {},
			warnings: [],
		},
		skippedFeatures: [],
		mockedCredentials: [],
		...overrides,
	};
}

describe('agent transcript with background wakes', () => {
	it('shows the first reply and each wake turn in order', () => {
		const transcript = singleTurnTranscript(
			result({
				finalText: 'Final report.',
				toolCalls: [call('create_plan'), call('delegate_subagent'), call('update_plan')],
				backgroundWakes: {
					firstReplyText: 'Research started.',
					wakes: [
						{
							jobs: [{ title: 'Market size', status: 'completed' }],
							finalText: 'Final report.',
							toolCallCount: 1,
						},
					],
				},
			}),
		);

		expect(transcript).toEqual([
			{
				userMessage: 'Research the EV market',
				steps: [
					{ kind: 'tool-call', toolName: 'create_plan', args: {}, result: {} },
					{ kind: 'tool-call', toolName: 'delegate_subagent', args: {}, result: {} },
					{ kind: 'agent-text', text: 'Research started.' },
				],
			},
			{
				heading:
					'Background jobs settled: "Market size" (completed). The Agent woke to receive their results. No user message was sent.',
				steps: [
					{ kind: 'tool-call', toolName: 'update_plan', args: {}, result: {} },
					{ kind: 'agent-text', text: 'Final report.' },
				],
			},
		]);
	});

	it('keeps one turn when no background wake ran', () => {
		const transcript = singleTurnTranscript(
			result({ finalText: 'Done.', toolCalls: [call('lookup')] }),
		);

		expect(transcript).toEqual([
			{
				userMessage: 'Research the EV market',
				steps: [
					{ kind: 'tool-call', toolName: 'lookup', args: {}, result: {} },
					{ kind: 'agent-text', text: 'Done.' },
				],
			},
		]);
	});
});
