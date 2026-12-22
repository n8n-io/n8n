/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AgentRunTile from '@/features/agents/components/runs/AgentRunTile.vue';
import type { AgentRunLineData } from '@/features/agents/components/runs/agentRunTile.types';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

vi.mock('@vueuse/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@vueuse/core')>()),
	usePreferredReducedMotion: () => ({ value: 'no-preference' }),
}));

const user: AgentRunLineData = { id: 'user', role: 'user', kind: 'user', text: 'Hi', step: 0 };
const lane = (
	id: string,
	kind: AgentRunLineData['kind'],
	text = `${id} reply`,
): AgentRunLineData => ({ id, role: 'agent', kind, text, label: id, runId: `run-${id}` });

const statusOf = (wrapper: ReturnType<typeof mount>) =>
	wrapper.get('[data-test-id="agent-run-tile-status"]').text();
const lineIds = (wrapper: ReturnType<typeof mount>) =>
	wrapper.findAll('[data-test-id="agent-run-line"]').map((line) => line.attributes('data-line-id'));

describe('AgentRunTile', () => {
	afterEach(() => vi.useRealTimers());

	it('shows the elapsed time while it runs and fades the line that did not change', () => {
		vi.useFakeTimers({ now: 70_000 });
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'running',
				startedAt: 5_000,
				focusLineId: 'agent',
				lines: [user, lane('agent', 'thinking', 'Thinking…')],
			},
		});

		expect(statusOf(wrapper)).toBe('1:05');
		expect(wrapper.get('[data-test-id="agent-run-tile"]').attributes('aria-busy')).toBe('true');
		const [userLine, agentLine] = wrapper.findAll('[data-test-id="agent-run-line"]');
		expect(userLine.classes().join(' ')).toMatch(/dim/);
		expect(agentLine.classes().join(' ')).not.toMatch(/dim/);
	});

	it('stops the elapsed time and the light while the updates are paused', async () => {
		vi.useFakeTimers({ now: 70_000 });
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'running',
				startedAt: 5_000,
				paused: true,
				lines: [user, lane('agent', 'thinking', 'Thinking…')],
			},
		});

		await vi.advanceTimersByTimeAsync(10_000);

		expect(statusOf(wrapper)).toBe('1:05');
		expect(wrapper.get('[data-test-id="agent-run-tile"]').classes().join(' ')).toMatch(/paused/);

		await wrapper.setProps({ paused: false });
		await vi.advanceTimersByTimeAsync(1_000);

		expect(statusOf(wrapper)).toBe('1:16');
	});

	it('tints and names the verdict of a single run that just finished', () => {
		const wrapper = mount(AgentRunTile, {
			props: { title: 'Refund', phase: 'done', lines: [user, lane('agent', 'not_achieved')] },
		});

		expect(statusOf(wrapper)).toBe('agentRunTile.status.not_achieved');
		expect(wrapper.get('[data-test-id="agent-run-tile"]').attributes('data-tone')).toBe('danger');
	});

	it('folds lanes that ended the same into one line and says Same', () => {
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'done',
				lines: [user, lane('now', 'achieved'), lane('trying', 'achieved')],
			},
		});

		expect(statusOf(wrapper)).toBe('agentRunTile.status.same');
		expect(lineIds(wrapper)).toEqual(['user', 'now']);
	});

	it('keeps every lane with its label when the lanes ended otherwise', () => {
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'done',
				lines: [user, lane('now', 'achieved'), lane('trying', 'not_achieved')],
			},
		});

		expect(statusOf(wrapper)).toBe('agentRunTile.status.worse:{"label":"trying"}');
		expect(lineIds(wrapper)).toEqual(['user', 'now', 'trying']);
		expect(wrapper.findAll('[data-test-id="agent-run-line-label"]')).toHaveLength(2);
		expect(wrapper.get('[data-test-id="agent-run-tile"]').attributes('data-tone')).toBeUndefined();
	});

	it('shows an ended comparison in columns and marks the better side', () => {
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'ended',
				layout: 'columns',
				lines: [user, lane('now', 'not_achieved'), lane('trying', 'achieved')],
			},
		});

		const columns = wrapper.get('[data-test-id="agent-run-tile-columns"]');
		const [now, trying] = columns.findAll('[data-test-id="agent-run-line"]');
		expect(now.classes().join(' ')).not.toMatch(/highlight/);
		expect(trying.classes().join(' ')).toMatch(/highlight/);
		expect(wrapper.get('[data-test-id="agent-run-tile"]').attributes('data-tone')).toBeUndefined();
	});

	it('runs a comparison in columns from the start, with the user line above them', () => {
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'running',
				layout: 'columns',
				focusLineId: 'trying',
				lines: [user, lane('now', 'thinking', 'Thinking…'), lane('trying', 'tool', 'Searched')],
			},
		});

		const columns = wrapper.get('[data-test-id="agent-run-tile-columns"]');
		expect(
			columns
				.findAll('[data-test-id="agent-run-line"]')
				.map((line) => line.attributes('data-line-id')),
		).toEqual(['now', 'trying']);
		expect(lineIds(wrapper)[0]).toBe('user');
		expect(wrapper.findAll('[data-test-id="agent-run-line-label"]')).toHaveLength(0);
		const [now] = columns.findAll('[data-test-id="agent-run-line"]');
		expect(now.classes().join(' ')).toMatch(/dim/);
	});

	it('keeps one slim line per column when a comparison ended the same, with no label', () => {
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'done',
				layout: 'columns',
				lines: [user, lane('now', 'achieved'), lane('trying', 'not_achieved')].map((line) =>
					line.id === 'trying' ? { ...line, kind: 'achieved' as const } : line,
				),
			},
		});

		expect(statusOf(wrapper)).toBe('');
		expect(wrapper.get('[data-test-id="agent-run-tile"]').attributes('data-same')).toBe('true');
		const texts = wrapper
			.get('[data-test-id="agent-run-tile-columns"]')
			.findAll('[data-test-id="agent-run-line-text"]')
			.map((text) => text.text());
		expect(texts).toEqual(['agentRunTile.slim.achieved', 'agentRunTile.slim.achieved']);
		expect(
			wrapper.get('[data-test-id="agent-run-tile-columns"]').findAll('[class*="highlight"]'),
		).toHaveLength(0);
	});

	it('sends the run and the step of a clicked line', async () => {
		const wrapper = mount(AgentRunTile, {
			props: {
				title: 'Refund',
				phase: 'running',
				lines: [user, { ...lane('agent', 'tool', 'Read BILL-482'), step: 3 }],
			},
		});

		await wrapper.get('[data-line-id="agent"]').trigger('click');

		expect(wrapper.emitted('select')).toEqual([
			[{ lineId: 'agent', role: 'agent', runId: 'run-agent', step: 3 }],
		]);
	});

	it('types new text in while live, and shows it at once when ended', async () => {
		vi.useFakeTimers();
		const lines = [user, lane('agent', 'thinking', '')];
		const wrapper = mount(AgentRunTile, { props: { title: 'Refund', phase: 'running', lines } });

		await wrapper.setProps({ lines: [user, lane('agent', 'agent', 'Done')] });
		const text = () => wrapper.get('[data-line-id="agent"] [data-test-id="agent-run-line-text"]');
		expect(text().text()).toBe('');
		vi.advanceTimersByTime(200);
		await wrapper.vm.$nextTick();
		expect(text().text()).toBe('Done');

		await wrapper.setProps({ phase: 'ended', lines: [user, lane('agent', 'achieved', 'Fine')] });
		expect(text().text()).toBe('Fine');
	});
});
