import { describe, expect, it } from 'vitest';
import { convertDbMessages } from '@/features/ai/shared/agentsChat/messageMappers';
import { getTurnLayout, getTurnTimes } from '@/features/ai/shared/agentsChat/turnParts';
import type { AgentsChatMessage } from '@/features/ai/shared/agentsChat/types';

function partNames(parts: ReturnType<typeof getTurnLayout>['trace']): string[] {
	return parts.map((part) => {
		if (part.type === 'reasoning') return `reasoning:${part.segment.id}`;
		if (part.type === 'tool-call') return `tool:${part.toolCallId}`;
		return `text:${part.text}`;
	});
}

const orderedRun: AgentsChatMessage = {
	id: 'a1',
	role: 'assistant',
	content: 'Checking the credentials.Done.',
	thinkingSegments: [
		{ id: 'r1', content: 'Find the nodes.' },
		{ id: 'r2', content: 'The credential exists.' },
	],
	toolCalls: [
		{ tool: 'search', toolCallId: 'tc1', state: 'done' },
		{ tool: 'build', toolCallId: 'tc2', state: 'done' },
	],
	renderParts: [
		{ type: 'reasoning', segmentId: 'r1' },
		{ type: 'tool-call', toolCallId: 'tc1' },
		{ type: 'text', text: 'Checking the credentials.' },
		{ type: 'reasoning', segmentId: 'r2' },
		{ type: 'tool-call', toolCallId: 'tc2' },
		{ type: 'text', text: 'Done.' },
	],
};

describe('getTurnLayout', () => {
	it('keeps the real order and puts the narration in the trace', () => {
		const layout = getTurnLayout([orderedRun]);

		expect(partNames(layout.trace)).toEqual([
			'reasoning:r1',
			'tool:tc1',
			'text:Checking the credentials.',
			'reasoning:r2',
			'tool:tc2',
		]);
		expect(partNames(layout.response)).toEqual(['text:Done.']);
		expect(layout.response[0].partIndex).toBe(5);
	});

	it('keeps the old order for a message without ordered parts', () => {
		const layout = getTurnLayout([
			{
				id: 'a1',
				role: 'assistant',
				content: 'Answer',
				thinking: 'Legacy reasoning.',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
			},
		]);

		expect(partNames(layout.trace)).toEqual(['reasoning:a1:reasoning', 'tool:tc1']);
		expect(partNames(layout.response)).toEqual(['text:Answer']);
	});

	it('keeps persisted tool calls without IDs in their original positions', () => {
		const messages = convertDbMessages([
			{
				id: 'a1',
				role: 'assistant',
				content: [
					{ type: 'tool-call', toolName: 'search', state: 'resolved' },
					{ type: 'reasoning', text: 'Found a match. Fetch the details.' },
					{ type: 'tool-call', toolName: 'fetch', state: 'resolved' },
					{ type: 'text', text: 'Done.' },
				],
			},
		]);

		const layout = getTurnLayout(messages);

		expect(partNames(layout.trace)).toEqual([
			'tool:a1:tool-call:0',
			'reasoning:a1:reasoning:1',
			'tool:a1:tool-call:2',
		]);
		expect(messages[0].toolCalls?.map(({ toolCallId }) => toolCallId)).toEqual([
			'a1:tool-call:0',
			'a1:tool-call:2',
		]);
		expect(partNames(layout.response)).toEqual(['text:Done.']);
	});

	it('leaves out the tool calls that the chat hides', () => {
		const layout = getTurnLayout([orderedRun], new Set(['tc1']));

		expect(partNames(layout.trace)).toEqual([
			'reasoning:r1',
			'tool:tc1',
			'text:Checking the credentials.',
			'reasoning:r2',
		]);
	});

	it('keeps the text before an interactive call beside its card', () => {
		const layout = getTurnLayout(
			[
				{
					id: 'a1',
					role: 'assistant',
					content: 'Which channel?Waiting.',
					toolCalls: [
						{ tool: 'search', toolCallId: 'tc1', state: 'done' },
						{ tool: 'ask', toolCallId: 'tc2', state: 'done' },
					],
					renderParts: [
						{ type: 'tool-call', toolCallId: 'tc1' },
						{ type: 'text', text: 'Which channel?' },
						{ type: 'tool-call', toolCallId: 'tc2' },
						{ type: 'text', text: 'Waiting.' },
					],
				},
			],
			undefined,
			new Set(['tc2']),
		);

		expect(partNames(layout.trace)).toEqual(['tool:tc1', 'tool:tc2']);
		expect(
			layout.response.map(({ text, beforeToolCallId }) => ({ text, beforeToolCallId })),
		).toEqual([
			{ text: 'Which channel?', beforeToolCallId: 'tc2' },
			{ text: 'Waiting.', beforeToolCallId: undefined },
		]);
	});

	it('reads the order across the steps of a run', () => {
		const layout = getTurnLayout([
			{
				id: 's1',
				role: 'assistant',
				content: 'Searching.',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
				renderParts: [
					{ type: 'text', text: 'Searching.' },
					{ type: 'tool-call', toolCallId: 'tc1' },
				],
			},
			{ id: 's2', role: 'assistant', content: 'Answer' },
		]);

		expect(partNames(layout.trace)).toEqual(['text:Searching.', 'tool:tc1']);
		expect(partNames(layout.response)).toEqual(['text:Answer']);
	});
});

describe('getTurnTimes', () => {
	it('uses the turn times of the messages', () => {
		expect(
			getTurnTimes([
				{ ...orderedRun, turnStartedAt: 1_000, turnStoppedAt: 61_000 },
				{ id: 'a2', role: 'assistant', content: '', turnStartedAt: 1_000, turnStoppedAt: 75_000 },
			]),
		).toEqual({ start: 1_000, end: 75_000 });
	});

	it('falls back to the times of the steps', () => {
		expect(
			getTurnTimes([
				{
					id: 'a1',
					role: 'assistant',
					content: '',
					thinkingSegments: [{ id: 'r1', content: 'Plan.', startTime: 2_000, endTime: 4_000 }],
					toolCalls: [
						{ tool: 'search', toolCallId: 'tc1', state: 'done', startTime: 5_000, endTime: 9_000 },
					],
				},
			]),
		).toEqual({ start: 2_000, end: 9_000 });
	});
});
