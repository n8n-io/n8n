/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AgentRunRows from '@/features/agents/components/runs/AgentRunRows.vue';
import type {
	RunRow,
	RunRowsColumn,
	RunRowsTotal,
} from '@/features/agents/components/runs/agentRunRows.types';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

const single: RunRowsColumn[] = [{ id: 'agent', model: '' }];
const pair: RunRowsColumn[] = [
	{ id: 'now', label: 'Now', model: 'gpt-terra' },
	{ id: 'trying', label: 'Trying', model: 'gpt-mini' },
];

const row = (id: string, patch: Partial<RunRow> = {}): RunRow => ({
	id,
	goal: `Goal ${id}`,
	cells: [{ columnId: 'agent', status: 'running', startedAt: 0 }],
	done: false,
	...patch,
});

describe('AgentRunRows', () => {
	afterEach(() => vi.useRealTimers());

	it('shows a single run without a header, with the live line and the timer', () => {
		vi.useFakeTimers({ now: 61_000 });
		const wrapper = mount(AgentRunRows, {
			props: {
				columns: single,
				rows: [row('a', { line: { text: 'Searched Linear', thinking: false } })],
			},
		});

		expect(wrapper.get('[data-test-id="agent-run-rows"]').attributes('data-mode')).toBe('single');
		expect(wrapper.text()).not.toContain('agentRunRows.goal');
		expect(wrapper.get('[data-test-id="agent-run-row-line"]').text()).toBe('Searched Linear');
		expect(wrapper.get('[data-test-id="agent-run-row-cell"]').text()).toBe('1:01');
		expect(wrapper.get('[data-test-id="agent-run-rows-progress"]').text()).toContain(
			'agentRunRows.progress.running:{"done":"0","total":"1"}',
		);
	});

	it('folds a row where both models ended the same, and names the model that missed', () => {
		const wrapper = mount(AgentRunRows, {
			props: {
				columns: pair,
				rows: [
					row('same', {
						done: true,
						cells: [
							{ columnId: 'now', status: 'ok' },
							{ columnId: 'trying', status: 'ok' },
						],
					}),
					row('missed', {
						done: true,
						missedColumnId: 'trying',
						line: { text: 'Gave generic advice', columnId: 'trying' },
						cells: [
							{ columnId: 'now', status: 'ok', sessionId: 's-now' },
							{ columnId: 'trying', status: 'failed', sessionId: 's-trying' },
						],
					}),
				],
			},
		});

		const rows = wrapper.findAll('[data-test-id="agent-run-row"]');
		expect(rows[0].attributes('data-same')).toBe('true');
		expect(rows[1].attributes('data-same')).toBeUndefined();
		const line = rows[1].get('[data-test-id="agent-run-row-line"]').text();
		expect(line).toContain('gpt-mini');
		expect(line).toContain('agentRunRows.missed:{"reason":"Gave generic advice"}');
		// One line on screen; the whole line is in the tooltip.
		expect(rows[1].get('[data-test-id="agent-run-row-line"]').attributes('title')).toBe(
			'gpt-mini agentRunRows.missed:{"reason":"Gave generic advice"}',
		);
		expect(wrapper.get('[data-test-id="agent-run-rows-progress"]').text()).toContain(
			'agentRunRows.progress.done',
		);
	});

	it('opens the session of the model that missed from the row, and of a cell from the cell', async () => {
		const wrapper = mount(AgentRunRows, {
			props: {
				columns: pair,
				rows: [
					row('missed', {
						done: true,
						missedColumnId: 'trying',
						cells: [
							{ columnId: 'now', status: 'ok', sessionId: 's-now' },
							{ columnId: 'trying', status: 'failed', sessionId: 's-trying' },
						],
					}),
				],
			},
		});

		await wrapper.get('[data-test-id="agent-run-row-open"]').trigger('click');
		await wrapper.get('[data-test-id="agent-run-row-cell"][data-column="now"]').trigger('click');

		const opened = wrapper
			.emitted('open')
			?.map(([, cell]) => (cell as { sessionId: string }).sessionId);
		expect(opened).toEqual(['s-trying', 's-now']);
	});

	it('reveals the totals only when every row is done, and marks the better value', async () => {
		const totals: RunRowsTotal[] = [
			{
				id: 'cost',
				label: 'Cost per run',
				values: [
					{ columnId: 'now', text: '$0.04' },
					{ columnId: 'trying', text: '$0.01', better: true },
				],
			},
		];
		const running = row('a', {
			cells: [
				{ columnId: 'now', status: 'running' },
				{ columnId: 'trying', status: 'running' },
			],
		});
		const wrapper = mount(AgentRunRows, { props: { columns: pair, rows: [running], totals } });
		const end = () => wrapper.get('[data-test-id="agent-run-rows-totals"]');
		expect(end().attributes('aria-hidden')).toBe('true');

		await wrapper.setProps({
			rows: [
				{
					...running,
					done: true,
					cells: [
						{ columnId: 'now', status: 'ok' },
						{ columnId: 'trying', status: 'ok' },
					],
				},
			],
		});

		expect(end().attributes('aria-hidden')).toBeUndefined();
		const values = wrapper.findAll('[data-test-id="agent-run-rows-total-value"]');
		expect(values.map((value) => value.attributes('data-better'))).toEqual([undefined, 'true']);
	});

	it('keeps the fix action on a failed goal', () => {
		const wrapper = mount(AgentRunRows, {
			props: {
				columns: single,
				rows: [
					row('a', {
						done: true,
						canFix: true,
						cells: [{ columnId: 'agent', status: 'failed' }],
					}),
				],
			},
			slots: { 'row-actions': '<button data-test-id="fix">Fix</button>' },
		});

		expect(wrapper.find('[data-test-id="fix"]').exists()).toBe(true);
	});

	it('shows the row end after the cells of a finished row only', () => {
		const slots = { 'row-end': '<button data-test-id="mark">Mark</button>' };
		const rows = (done: boolean) => [
			row('a', { done, canMark: true, cells: [{ columnId: 'agent', status: 'ok' }] }),
		];
		const running = mount(AgentRunRows, { props: { columns: single, rows: rows(false) }, slots });
		const finished = mount(AgentRunRows, { props: { columns: single, rows: rows(true) }, slots });

		expect(running.find('[data-test-id="mark"]').exists()).toBe(false);
		expect(finished.find('[data-test-id="mark"]').exists()).toBe(true);
	});

	it('says "Goal missed" with a replay link, and names each replay cell', async () => {
		const wrapper = mount(AgentRunRows, {
			props: {
				columns: pair,
				firstColumnLabel: 'Example',
				rows: [
					row('miss', {
						done: true,
						goal: 'Okta SAML login',
						missedColumnId: 'trying',
						line: { text: 'Goal missed', columnId: 'trying', plain: true, replay: true },
						cells: [
							{ columnId: 'now', status: 'ok', sessionId: 's-now' },
							{ columnId: 'trying', status: 'failed', sessionId: 's-try' },
						],
					}),
				],
			},
		});

		expect(wrapper.text()).toContain('Example');
		const line = wrapper.get('[data-test-id="agent-run-row-line"]').text();
		expect(line).toContain('Goal missed');
		expect(line).not.toContain('agentRunRows.missed');
		await wrapper.get('[data-test-id="agent-run-row-replay"]').trigger('click');
		expect(wrapper.emitted('open')?.[0]?.[1]).toEqual(
			expect.objectContaining({ sessionId: 's-try' }),
		);
		const [, trying] = wrapper.findAll('[data-test-id="agent-run-row-cell"]');
		expect(trying.attributes('aria-label')).toBe(
			'agentRunRows.cellOpen:{"example":"Okta SAML login","model":"gpt-mini","result":"agentRunRows.result.failed"}',
		);
	});

	it('shows a check that could not run as its own status, and the note once', () => {
		const wrapper = mount(AgentRunRows, {
			props: {
				columns: single,
				note: 'Sample checks',
				rows: [
					row('u', {
						done: true,
						cells: [{ columnId: 'agent', status: 'unchecked' }],
						line: { text: "The goal check couldn't run" },
					}),
				],
			},
		});

		expect(wrapper.get('[data-test-id="agent-run-row-cell"]').attributes('data-status')).toBe(
			'unchecked',
		);
		expect(wrapper.get('[role="img"]').attributes('aria-label')).toBe(
			'agentRunRows.status.unchecked',
		);
		expect(wrapper.get('[data-test-id="agent-run-rows-progress"]').text()).toContain(
			'agentRunRows.progress.withNote',
		);
	});
});
