import { describe, it, expect, beforeEach } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import type { InstanceAiAgentNode, InstanceAiTimelineEntry } from '@n8n/api-types';
import { createThreadComponentRenderer, makeThread } from './createThreadComponentRenderer';
import AgentTimeline from '@/features/ai/instanceAi/components/AgentTimeline.vue';
import type { PendingConfirmationItem } from '@/features/ai/instanceAi/instanceAi.store';

const renderOptions = {
	global: {
		stubs: {
			AiActivityTrace: { template: '<div data-test-id="activity" />' },
			AgentSection: { template: '<div />' },
			AnsweredQuestions: { template: '<div data-test-id="answered-questions" />' },
			TimelineTextSegment: {
				props: ['entry'],
				template: '<div data-test-id="answer-text">{{ entry.content }}</div>',
			},
		},
	},
};

const renderComponent = createThreadComponentRenderer(AgentTimeline, renderOptions);

const timeline: InstanceAiTimelineEntry[] = [
	{ type: 'reasoning', responseId: 'r1', content: 'Find the nodes.' },
	{ type: 'tool-call', responseId: 'r1', toolCallId: 'tc-1' },
	{ type: 'text', responseId: 'r2', content: 'Checking the credentials.' },
	{ type: 'reasoning', responseId: 'r2', content: 'The Slack credential exists.' },
	{ type: 'text', responseId: 'r3', content: 'Done. The workflow posts a summary.' },
];

function agentNode(overrides: Partial<InstanceAiAgentNode> = {}): InstanceAiAgentNode {
	return {
		agentId: 'root',
		role: 'orchestrator',
		status: 'completed',
		textContent: '',
		reasoning: '',
		toolCalls: [{ toolCallId: 'tc-1', toolName: 'search-nodes', args: {}, isLoading: false }],
		children: [],
		timeline,
		startedAt: '2026-01-01T00:00:00.000Z',
		completedAt: '2026-01-01T00:01:12.000Z',
		...overrides,
	};
}

function texts(container: Element): string[] {
	return [...container.querySelectorAll('[data-test-id="answer-text"]')].map(
		(text) => text.textContent ?? '',
	);
}

describe('AgentTimeline settled work', () => {
	beforeEach(() => {
		createTestingPinia({ stubActions: false });
	});

	it('collapses the work and the narration of a finished turn above the response', () => {
		const { container, getByTestId } = renderComponent({ props: { agentNode: agentNode() } });

		expect(getByTestId('ai-activity-work-group')).toHaveTextContent('Worked for 1m 12s');
		expect(texts(container)).toEqual(['Done. The workflow posts a summary.']);
	});

	it('shows the work and the narration in order while the turn runs', () => {
		const { container, queryByTestId, getAllByTestId } = renderComponent({
			props: { agentNode: agentNode({ status: 'active', completedAt: undefined }) },
		});

		expect(queryByTestId('ai-activity-work-group')).not.toBeInTheDocument();
		expect(getAllByTestId('activity')).toHaveLength(2);
		expect(texts(container)).toEqual([
			'Checking the credentials.',
			'Done. The workflow posts a summary.',
		]);
	});

	it.each([
		{ confirmationMessageId: 'msg-1', collapsed: true },
		{ confirmationMessageId: 'msg-background', collapsed: false },
	])(
		'collapses a live turn only for a confirmation of its own message ($confirmationMessageId)',
		({ confirmationMessageId, collapsed }) => {
			const thread = makeThread();
			Object.assign(thread, {
				isAwaitingConfirmation: true,
				actionableConfirmations: [{ messageId: confirmationMessageId } as PendingConfirmationItem],
			});
			const render = createThreadComponentRenderer(AgentTimeline, renderOptions, () => thread);
			const { queryByTestId } = render({
				props: {
					agentNode: agentNode({ status: 'active', completedAt: undefined }),
					messageId: 'msg-1',
				},
			});

			expect(queryByTestId('ai-activity-work-group') !== null).toBe(collapsed);
		},
	);

	it.each([
		{ rootRunId: 'run-1', duration: 'Worked for 1m 12s' },
		{ rootRunId: 'run-2', duration: 'Worked for 3s' },
	])(
		'uses the root times only when the tool calls belong to the root run ($rootRunId)',
		({ rootRunId, duration }) => {
			const { getByTestId } = renderComponent({
				props: {
					agentNode: agentNode({
						runId: rootRunId,
						toolCalls: [
							{
								toolCallId: 'tc-1',
								toolName: 'search-nodes',
								args: {},
								isLoading: false,
								runId: 'run-1',
								startedAt: '2026-01-01T00:00:05.000Z',
								completedAt: '2026-01-01T00:00:08.000Z',
							},
						],
					}),
				},
			});

			expect(getByTestId('ai-activity-work-group')).toHaveTextContent(duration);
		},
	);

	it('keeps the work of a failed turn open', () => {
		const { queryByTestId, getAllByTestId } = renderComponent({
			props: { agentNode: agentNode({ status: 'error' }) },
		});

		expect(queryByTestId('ai-activity-work-group')).not.toBeInTheDocument();
		expect(getAllByTestId('activity')).toHaveLength(2);
	});

	it.each([
		{ interrupted: false, resumedDuration: '22s' },
		{ interrupted: true, resumedDuration: '7s' },
	])(
		'times the work on each side of a question (interrupted: $interrupted)',
		({ interrupted, resumedDuration }) => {
			const node = agentNode({
				toolCalls: [
					{
						toolCallId: 'tc-1',
						toolName: 'search-nodes',
						args: {},
						isLoading: false,
						startedAt: '2026-01-01T00:00:05.000Z',
						completedAt: '2026-01-01T00:00:08.000Z',
					},
					{
						toolCallId: 'tc-q',
						toolName: 'ask-user',
						args: {},
						isLoading: false,
						startedAt: '2026-01-01T00:00:10.000Z',
						completedAt: '2026-01-01T00:00:50.000Z',
						...(interrupted && { interrupted: true }),
						confirmation: {
							requestId: 'q1',
							severity: 'info',
							message: 'q',
							inputType: 'questions',
						},
					},
					{
						toolCallId: 'tc-2',
						toolName: 'search-nodes',
						args: {},
						isLoading: false,
						startedAt: '2026-01-01T00:01:05.000Z',
					},
				],
				timeline: [
					{ type: 'reasoning', responseId: 'r1', content: 'Find the nodes.' },
					{ type: 'tool-call', responseId: 'r1', toolCallId: 'tc-1' },
					{ type: 'tool-call', responseId: 'r1', toolCallId: 'tc-q' },
					{ type: 'reasoning', responseId: 'r2', content: 'The user picked Slack.' },
					{ type: 'tool-call', responseId: 'r2', toolCallId: 'tc-2' },
					{ type: 'text', responseId: 'r2', content: 'Done.' },
				],
			});
			const { getAllByTestId, getByTestId } = renderComponent({ props: { agentNode: node } });

			expect(getAllByTestId('ai-activity-work-group').map((group) => group.textContent)).toEqual([
				expect.stringContaining('Worked for 10s'),
				expect.stringContaining(`Worked for ${resumedDuration}`),
			]);
			expect(getByTestId('answered-questions')).toBeInTheDocument();
		},
	);
});
