import type { InstanceAiEvalAgentExecutionResult } from '@n8n/api-types';
import { describe, expect, it, vi } from 'vitest';

import { runAgentConversation, singleTurnTranscript } from '../harness/agent-conversation';
import type { AgentUserContext } from '../utils/user-proxy/agent-user';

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
				backgroundWake: true,
				steps: [
					{ kind: 'tool-call', toolName: 'update_plan', args: {}, result: {} },
					{ kind: 'agent-text', text: 'Final report.' },
				],
			},
		]);
	});

	it('keeps each wake with its own tool calls and reply, in order', () => {
		const transcript = singleTurnTranscript(
			result({
				finalText: 'Final report.',
				toolCalls: [
					call('delegate_subagent'),
					call('read_plan'),
					call('delegate_subagent'),
					call('update_plan'),
					call('close_plan'),
				],
				backgroundWakes: {
					firstReplyText: 'Research started.',
					wakes: [
						{
							jobs: [{ title: 'Competitors', status: 'completed' }],
							finalText: 'Competitors found. Started the keyword research.',
							toolCallCount: 2,
						},
						{
							jobs: [{ title: 'Keywords', status: 'failed' }],
							finalText: 'Final report.',
							toolCallCount: 2,
						},
					],
				},
			}),
		);

		expect(
			transcript.map((turn) => ({
				wake: turn.backgroundWake === true,
				tools: turn.steps.flatMap((step) => (step.kind === 'tool-call' ? [step.toolName] : [])),
				text: turn.steps.flatMap((step) => (step.kind === 'agent-text' ? [step.text] : [])),
			})),
		).toEqual([
			{ wake: false, tools: ['delegate_subagent'], text: ['Research started.'] },
			{
				wake: true,
				tools: ['read_plan', 'delegate_subagent'],
				text: ['Competitors found. Started the keyword research.'],
			},
			{ wake: true, tools: ['update_plan', 'close_plan'], text: ['Final report.'] },
		]);
		expect(transcript[2].heading).toContain('"Keywords" (failed)');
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

	it('shows the simulated user every Agent reply, also the replies before and between wakes', async () => {
		const seen: AgentUserContext[] = [];
		const user = {
			nextMessage: vi.fn().mockImplementation(async (context: AgentUserContext) => {
				seen.push(structuredClone(context));
				return seen.length === 1 ? { kind: 'message', message: 'Research Bend' } : { kind: 'done' };
			}),
		};

		await runAgentConversation({
			plans: [{ goal: 'Get a report', maxTurns: 3, opening: 'user' }],
			dataSetup: '',
			user,
			executeTurn: async (thread) =>
				result({
					finalText: 'Final report.',
					backgroundWakes: {
						firstReplyText: 'Research started.',
						wakes: [{ jobs: [], finalText: 'Final report.', toolCallCount: 0 }],
					},
					thread: {
						threadId: thread.threadId,
						resourceId: thread.resourceId,
						turn: thread.expectedTurn,
						userMessage: thread.message ?? '',
					},
				}),
		});

		expect(seen[1].transcript).toEqual([
			{ role: 'user', text: 'Research Bend' },
			{ role: 'assistant', text: 'Research started.' },
			{ role: 'assistant', text: 'Final report.' },
		]);
	});
});
