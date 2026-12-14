import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import SessionExecutionErrorItem from './SessionExecutionErrorItem.vue';
import type { TimelineItem } from '../../session-timeline.types';

describe('SessionExecutionErrorItem', () => {
	it.each([
		{
			status: 'error',
			label: 'Execution failed',
			fallback: 'The agent execution failed before completing.',
		},
		{
			status: 'interrupted',
			label: 'Execution interrupted',
			fallback: 'The agent execution was interrupted before completing.',
		},
	] as const)(
		'shows the $status status and fallback without content',
		({ status, label, fallback }) => {
			const item: TimelineItem = {
				kind: 'execution-error',
				executionId: 'e1',
				timestamp: 0,
				executionStatus: status,
			};
			const wrapper = mount(SessionExecutionErrorItem, { props: { item, selected: false } });
			expect(wrapper.text()).toContain(`${label}: ${fallback}`);
			wrapper.unmount();
		},
	);

	it('shows the guardrail callout for a model stop and keeps the time', () => {
		const item: TimelineItem = {
			kind: 'execution-error',
			executionId: 'e1',
			timestamp: Date.parse('2026-08-03T12:00:02.000Z'),
			guardrailCode: 'guardrail.pii.pii_1',
		};
		const wrapper = mount(SessionExecutionErrorItem, { props: { item, selected: false } });
		expect(wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]').text()).toBe(
			'Model call stopped by Guardrail PII detection',
		);
		expect(wrapper.text()).not.toContain('Run stopped');
		expect(wrapper.text()).toMatch(/\d/);
		wrapper.unmount();
	});

	it('keeps the budget stop row for a budget code', () => {
		const item: TimelineItem = {
			kind: 'execution-error',
			executionId: 'e1',
			timestamp: 0,
			guardrailCode: 'budget.session',
		};
		const wrapper = mount(SessionExecutionErrorItem, { props: { item, selected: false } });
		expect(wrapper.find('[data-test-id="agent-chat-guardrail-stop-callout"]').exists()).toBe(false);
		expect(wrapper.text()).toContain('Run stopped');
		expect(wrapper.text()).toContain('The session reached its cost cap.');
		wrapper.unmount();
	});

	it.each(['error', 'interrupted'] as const)(
		'preserves the supplied %s message',
		(executionStatus) => {
			const item: TimelineItem = {
				kind: 'execution-error',
				executionId: 'e1',
				timestamp: 0,
				executionStatus,
				content: 'The model connection closed.',
			};
			const wrapper = mount(SessionExecutionErrorItem, { props: { item, selected: false } });
			expect(wrapper.text()).toContain('The model connection closed.');
			expect(wrapper.text()).not.toContain('before completing.');
			expect(wrapper.text()).toContain(
				executionStatus === 'interrupted' ? 'Execution interrupted:' : 'Execution failed:',
			);
			wrapper.unmount();
		},
	);
});
