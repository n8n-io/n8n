import { N8nBadge } from '@n8n/design-system';
import ToolDataBlock from '@/features/ai/shared/components/ToolDataBlock/ToolDataBlock.vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SessionHitlItem from '../components/timeline-items/SessionHitlItem.vue';
import type { TimelineItem } from '../session-timeline.types';
import { VIEWS } from '@n8n/frontend-constants/views';

const resolve = vi.hoisted(() => vi.fn(() => ({ href: '/workflow/decision/executions/42' })));
vi.mock('vue-router', () => ({ useRouter: () => ({ resolve }) }));

vi.mock('@/app/utils/formatters/dateFormatter', () => ({
	convertToDisplayDate: () => ({ time: '10:42' }),
}));

enableAutoUnmount(afterEach);

function item(overrides: Partial<TimelineItem> = {}): TimelineItem {
	return {
		kind: 'suspension',
		executionId: 'e-1',
		timestamp: 1000,
		hitlRequestType: 'approval',
		hitlToolDisplayName: 'Send email',
		hitlRequest: { args: { subject: 'Hello' } },
		...overrides,
	};
}

function renderItem(overrides: Partial<TimelineItem> = {}, searchQuery = '') {
	return mount(SessionHitlItem, {
		props: { item: item(overrides), selected: false, searchQuery },
	});
}

describe('SessionHitlItem', () => {
	it('shows the request label, badge, and time with collapsed details', async () => {
		const wrapper = renderItem();
		expect(wrapper.text()).toContain('Approval request for Send email');
		expect(wrapper.getComponent(N8nBadge).text()).toBe('Approval requested');
		expect(wrapper.text()).toContain('10:42');
		expect(wrapper.get('button').attributes('aria-expanded')).toBe('false');
		await wrapper.get('button').trigger('click');
		expect(wrapper.get('button').attributes('aria-expanded')).toBe('true');
		expect(wrapper.getComponent(ToolDataBlock).props('value')).toEqual({ subject: 'Hello' });
	});

	it.each([
		['approved', 'Approved', 'success'],
		['declined', 'Declined', 'outline'],
		['responded', 'Response received', 'outline'],
	] as const)('shows the %s response badge and response data', async (status, label, theme) => {
		const wrapper = renderItem({
			kind: 'hitl-response',
			hitlResponseStatus: status,
			hitlResponse: { decision: status },
		});
		expect(wrapper.getComponent(N8nBadge).text()).toBe(label);
		expect(wrapper.getComponent(N8nBadge).props('variant')).toBe(theme);
		await wrapper.get('button').trigger('click');
		expect(wrapper.getComponent(ToolDataBlock).props('value')).toEqual({ decision: status });
	});

	it('opens matching request details for search and closes when search clears', async () => {
		const wrapper = renderItem({ hitlRequest: '{"args":{"subject":"Hello"}}' }, 'hello');
		expect(wrapper.get('button').attributes('aria-expanded')).toBe('true');
		expect(wrapper.getComponent(ToolDataBlock).props('value')).toEqual({ subject: 'Hello' });
		await wrapper.setProps({ searchQuery: '' });
		expect(wrapper.get('button').attributes('aria-expanded')).toBe('false');
	});

	it.each(['suspension', 'hitl-response'] as const)(
		'links the %s to the decision execution',
		async (kind) => {
			const wrapper = renderItem({
				kind,
				hitlResponse: { approved: true },
				approvalWorkflowId: 'decision',
				approvalWorkflowExecutionId: '42',
				workflowId: 'tool',
				workflowExecutionId: '99',
			});
			await wrapper.get('button').trigger('click');
			const link = wrapper.get('[data-test-id="open-approval-execution"]');
			expect(resolve).toHaveBeenLastCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: 'decision', executionId: '42' },
			});
			expect(link.attributes('href')).toBe('/workflow/decision/executions/42');
			expect(link.attributes('target')).toBe('_blank');
		},
	);

	it('keeps requests without data non-interactive', () => {
		const wrapper = renderItem({ hitlRequest: undefined });
		expect(wrapper.get('button').attributes('aria-disabled')).toBe('true');
		expect(wrapper.findComponent(ToolDataBlock).exists()).toBe(false);
	});

	it('shows plain response text without JSON parsing errors', async () => {
		const wrapper = renderItem({ kind: 'hitl-response', hitlResponse: 'Continue' });
		await wrapper.get('button').trigger('click');
		expect(wrapper.getComponent(ToolDataBlock).props('value')).toBe('Continue');
	});
});
