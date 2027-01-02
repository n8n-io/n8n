import type { N8nTooltip } from '@n8n/design-system';
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';

import SessionTurnUsage from '../components/timeline-items/SessionTurnUsage.vue';
import { SESSION_TIMELINE_SHOW_COST_KEY } from '../components/agentChatInjectionKeys';
import type { TimelineTurnUsage } from '../session-timeline.types';

enableAutoUnmount(afterEach);

// Render the card in place, so the test reads it without hovering.
const hoverCardStub = {
	template: '<div><slot name="trigger" /><slot name="content" :close="() => {}" /></div>',
};

const usage: TimelineTurnUsage = {
	inputTokens: 126_800,
	cacheReadTokens: 94_830,
	cacheWriteTokens: 31_920,
	outputTokens: 808,
	totalTokens: 127_608,
	cost: 0.0974,
	startedAt: 0,
	stoppedAt: 9_050,
};

function mountUsage(props: Partial<TimelineTurnUsage> = {}, showCost?: boolean) {
	return mount(SessionTurnUsage, {
		props: { usage: { ...usage, ...props } },
		global: {
			stubs: { N8nHoverCard: hoverCardStub },
			provide: showCost === undefined ? {} : { [SESSION_TIMELINE_SHOW_COST_KEY]: () => showCost },
		},
	});
}

describe('SessionTurnUsage', () => {
	it('shows the compact token count of the turn', () => {
		const wrapper = mountUsage();

		expect(wrapper.get('[data-testid="session-turn-usage"]').text()).toBe('127.6K');
	});

	it('breaks the input down into cache reads, cache writes and uncached tokens', () => {
		const detail = mountUsage().get('[data-testid="session-turn-usage-detail"]').text();

		expect(detail).toContain('9.1s');
		// Cache read: 94,830 of 127,608 tokens.
		expect(detail).toContain('74%');
		expect(detail).not.toContain('agentSessions.timeline.usage.cacheHitRate');
		// Cache write: 31,920. Not cached: 126,800 - 94,830 - 31,920 = 50. Output: 808.
		expect(detail).toContain('25%');
		expect(detail).toContain('<1%');
		expect(detail).toContain('1%');
	});

	it('shows the full token count of each part in a tooltip', () => {
		const tooltips: Array<VueWrapper<InstanceType<typeof N8nTooltip>>> = mountUsage()
			.get('[data-testid="session-turn-usage-detail"]')
			.findAllComponents({ name: 'N8nTooltip' });

		expect(tooltips.map((tooltip) => tooltip.props('content'))).toEqual([
			'94,830t',
			'31,920t',
			'50t',
			'808t',
		]);
	});

	it('fades the other parts when one part is hovered', async () => {
		const detail = mountUsage().get('[data-testid="session-turn-usage-detail"]');
		const isDimmed = (element: { classes: () => string[] }) =>
			element.classes().some((name) => name.includes('dimmed'));

		/** The first 4 rows are the parts. The last row is the cost. **/
		const parts = (tag: string) => detail.findAll(tag).slice(0, 4);

		await detail.findAll('dt')[0].trigger('mouseenter');

		expect(parts('dt').map(isDimmed)).toEqual([false, true, true, true]);
		expect(parts('dd').map(isDimmed)).toEqual([false, true, true, true]);

		await detail.findAll('dt')[0].trigger('mouseleave');

		expect(detail.findAll('dt').some(isDimmed)).toBe(false);
	});

	it('does not fade the other parts when a part without tokens is hovered', async () => {
		const detail = mountUsage({ cacheWriteTokens: 0 }).get(
			'[data-testid="session-turn-usage-detail"]',
		);

		await detail.findAll('dt')[1].trigger('mouseenter');

		expect(
			detail.findAll('dt').some((dt) => dt.classes().some((name) => name.includes('dimmed'))),
		).toBe(false);
	});

	it('shows the cost', () => {
		const detail = mountUsage().get('[data-testid="session-turn-usage-detail"]').text();

		expect(detail).toContain('$0.0974');
	});

	it('hides the cost when the host asks for it', () => {
		const detail = mountUsage({}, false).get('[data-testid="session-turn-usage-detail"]').text();

		expect(detail).not.toContain('$');
	});

	it('says so when the model reported no cache data', () => {
		const detail = mountUsage({ cacheReadTokens: null, cacheWriteTokens: null })
			.get('[data-testid="session-turn-usage-detail"]')
			.text();

		expect(detail).toContain('The model reported no prompt cache data for this turn.');
		expect(detail).not.toContain('Cache hit rate');
	});
});
