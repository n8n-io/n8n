import type { ModelComparisonReport } from '@n8n/api-types';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';

import type { ThreadDetail } from './useAgentThreadsApi';
import { plainReason, sessionSteps, useComparisonRunTiles } from './useComparisonRunTiles';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

const detail = (): ThreadDetail =>
	({
		thread: {},
		executions: [
			{
				userMessage: 'Is the 524 known?',
				timeline: [
					{ type: 'tool-call', name: 'openai.tool_search' },
					{ type: 'tool-call', name: 'Linear_list_issues' },
					{ type: 'text', content: '**Yes**, it is CET-221.\n\nMore detail.' },
				],
			},
		],
	}) as unknown as ThreadDetail;

const report = (overrides: Partial<ModelComparisonReport> = {}): ModelComparisonReport =>
	({
		status: 'completed',
		models: [
			{ modelKey: 'terra', model: 'openai/gpt-6.1-terra' },
			{ modelKey: 'mini', model: 'openai/gpt-5.4-mini' },
		],
		cases: [
			{
				goldCaseId: 'g-1',
				originalThreadId: 'case-1',
				caseTitle: 'Webhooks time out',
				goal: null,
				byModel: {
					terra: [
						{
							runId: 'r1',
							repeatIndex: 0,
							status: 'completed',
							verdict: 'achieved',
							sessionId: 's1',
							verdictReason: null,
							costUsd: null,
							latencyMs: null,
						},
					],
					mini: [
						{
							runId: 'r2',
							repeatIndex: 0,
							status: 'completed',
							verdict: 'not_achieved',
							sessionId: 's2',
							verdictReason: null,
							costUsd: null,
							latencyMs: null,
						},
					],
				},
			},
		],
		...overrides,
	}) as unknown as ModelComparisonReport;

describe('plainReason', () => {
	it('keeps the first line without markdown marks', () => {
		expect(plainReason('## **Yes**, it is known\nmore')).toBe('Yes, it is known');
	});
});

describe('sessionSteps', () => {
	it('lists user messages, named tool calls and replies, and leaves out internal tools', () => {
		expect(sessionSteps(detail(), (tool) => `Used ${tool}`)).toEqual([
			{ role: 'user', kind: 'user', text: 'Is the 524 known?', step: 0 },
			{ role: 'agent', kind: 'tool', text: 'Used Linear list issues', step: 1 },
			{ role: 'agent', kind: 'agent', text: 'Yes, it is CET-221.', step: 2 },
		]);
	});
});

describe('useComparisonRunTiles', () => {
	it('shows a finished comparison as ended columns, with the verdict and the last reply of each model', async () => {
		const load = vi.fn(async () => detail());
		const scope = effectScope();
		const { tiles, settled } = scope.run(() => useComparisonRunTiles(ref(report()), load))!;
		await flushPromises();

		expect(load).toHaveBeenCalledWith('s1');
		const [tile] = tiles.value;
		expect(tile).toMatchObject({ phase: 'ended', title: 'Webhooks time out', same: false });
		expect(tile.lines.map((line) => [line.id, line.kind, line.text, line.label])).toEqual([
			['terra', 'achieved', 'Yes, it is CET-221.', 'gpt-6.1-terra'],
			['mini', 'not_achieved', 'Yes, it is CET-221.', 'gpt-5.4-mini'],
		]);
		expect(tile.sessionByLine).toEqual({ terra: 's1', mini: 's2' });
		expect(settled.value).toBe(true);
		scope.stop();
	});

	it('shows the goal of a finished case, and the reason of each verdict in place of the last reply', async () => {
		const withReasons = report();
		withReasons.cases[0].goal = 'Find out if the 524 is known';
		withReasons.cases[0].byModel.terra[0].verdictReason = '**It found** CET-221.';
		const scope = effectScope();
		const { tiles } = scope.run(() =>
			useComparisonRunTiles(ref(withReasons), async () => detail()),
		)!;
		await flushPromises();

		const [tile] = tiles.value;
		expect(tile.lines.find((line) => line.role === 'user')?.text).toBe(
			'agentRunTile.line.wanted:{"goal":"Find out if the 524 is known"}',
		);
		const textOf = (id: string) => tile.lines.find((line) => line.id === id)?.text;
		expect(textOf('terra')).toBe('It found CET-221.');
		// A run with no reason keeps its last reply.
		expect(textOf('mini')).toBe('Yes, it is CET-221.');
	});

	it('shows no goal line for a finished case whose goal is not known', async () => {
		const scope = effectScope();
		const { tiles } = scope.run(() => useComparisonRunTiles(ref(report()), async () => detail()))!;
		await flushPromises();

		expect(tiles.value[0].lines.some((line) => line.role === 'user')).toBe(false);
	});

	it('checks a watched row before its verdicts land, then holds back the numbers until all is done', async () => {
		vi.useFakeTimers();
		const running = report({
			status: 'running',
			cases: [
				{
					goldCaseId: 'g-1',
					originalThreadId: 'case-1',
					caseTitle: 'Webhooks time out',
					goal: null,
					byModel: {
						terra: [
							{
								runId: 'r1',
								repeatIndex: 0,
								status: 'running',
								verdict: null,
								sessionId: null,
								verdictReason: null,
								costUsd: null,
								latencyMs: null,
							},
						],
						mini: [
							{
								runId: 'r2',
								repeatIndex: 0,
								status: 'running',
								verdict: null,
								sessionId: null,
								verdictReason: null,
								costUsd: null,
								latencyMs: null,
							},
						],
					},
				},
			],
		});
		const value = ref(running);
		const scope = effectScope();
		const { tiles, settled } = scope.run(() =>
			useComparisonRunTiles(
				value,
				vi.fn(async () => ({ thread: {}, executions: [] }) as unknown as ThreadDetail),
			),
		)!;
		value.value = report();
		await flushPromises();

		expect(tiles.value[0].phase).toBe('checking');
		expect(settled.value).toBe(false);
		vi.advanceTimersByTime(700);
		expect(tiles.value[0].phase).toBe('done');
		expect(tiles.value[0].animate).toBe(true);
		expect(settled.value).toBe(true);
		scope.stop();
		vi.useRealTimers();
	});

	it('shows only the models that it is given', async () => {
		const scope = effectScope();
		const { tiles } = scope.run(() =>
			useComparisonRunTiles(
				ref(report()),
				vi.fn(async () => detail()),
				ref(['terra']),
			),
		)!;
		await flushPromises();

		expect(tiles.value[0].lines.map((line) => line.id)).toEqual(['terra']);
		scope.stop();
	});

	it('shows a running run as thinking and a queued one as waiting', () => {
		const running = report({
			status: 'running',
			cases: [
				{
					goldCaseId: 'g-1',
					originalThreadId: 'case-1',
					caseTitle: 'Webhooks time out',
					goal: null,
					byModel: {
						terra: [
							{
								runId: 'r1',
								repeatIndex: 0,
								status: 'running',
								verdict: null,
								sessionId: null,
								verdictReason: null,
								costUsd: null,
								latencyMs: null,
							},
						],
						mini: [
							{
								runId: 'r2',
								repeatIndex: 0,
								status: 'queued',
								verdict: null,
								sessionId: null,
								verdictReason: null,
								costUsd: null,
								latencyMs: null,
							},
						],
					},
				},
			],
		});
		const scope = effectScope();
		const { tiles } = scope.run(() => useComparisonRunTiles(ref(running), vi.fn()))!;

		const [tile] = tiles.value;
		expect(tile.phase).toBe('running');
		expect(tile.startedAt).toEqual(expect.any(Number));
		expect(tile.lines.map((line) => [line.id, line.kind, line.text])).toEqual([
			['user', 'user', 'Webhooks time out'],
			['terra', 'thinking', 'agentRunTile.line.thinking'],
			['mini', 'waiting', 'agentRunTile.line.waiting'],
		]);
		scope.stop();
	});
	describe('while a run goes on', () => {
		const runningReport = (status: 'running' | 'completed') =>
			report({
				status,
				models: [{ modelKey: 'terra', model: 'openai/gpt-6.1-terra' }] as never,
				cases: [
					{
						goldCaseId: 'g-1',
						originalThreadId: 'case-1',
						caseTitle: 'Webhooks time out',
						goal: null,
						byModel: {
							terra: [
								{
									runId: 'r1',
									repeatIndex: 0,
									status,
									verdict: status === 'completed' ? 'achieved' : null,
									sessionId: 's1',
									verdictReason: null,
									costUsd: null,
									latencyMs: null,
								},
							],
						},
					},
				],
			});

		const partial = (timeline: unknown[]): ThreadDetail =>
			({ thread: {}, executions: [{ userMessage: 'Is the 524 known?', timeline }] }) as never;

		it('shows the steps of the session as they land, and does not play them back at the end', async () => {
			vi.useFakeTimers();
			try {
				const current = ref(runningReport('running'));
				let session = partial([{ type: 'tool-call', name: 'Linear_list_issues' }]);
				const load = vi.fn(async () => session);
				const scope = effectScope();
				const { tiles } = scope.run(() => useComparisonRunTiles(current, load))!;
				await flushPromises();

				expect(load).toHaveBeenCalledWith('s1');
				const agentLine = () => tiles.value[0].lines.find((line) => line.id === 'terra');
				expect(agentLine()).toMatchObject({ kind: 'tool' });

				session = partial([
					{ type: 'tool-call', name: 'Linear_list_issues' },
					{ type: 'text', content: 'Yes, it is CET-221.' },
				]);
				await vi.advanceTimersByTimeAsync(2500);
				expect(agentLine()).toMatchObject({ kind: 'agent', text: 'Yes, it is CET-221.' });

				// The run ends. The tile goes on to the verdict at once, with no playback of what it showed.
				current.value = runningReport('completed');
				await flushPromises();
				await vi.advanceTimersByTimeAsync(5000);

				expect(agentLine()).toMatchObject({ kind: 'achieved', text: 'Yes, it is CET-221.' });
				scope.stop();
			} finally {
				vi.useRealTimers();
			}
		});

		it('stops reading the session when the run ends', async () => {
			vi.useFakeTimers();
			try {
				const current = ref(runningReport('running'));
				const load = vi.fn(async () => partial([]));
				const scope = effectScope();
				scope.run(() => useComparisonRunTiles(current, load));
				await flushPromises();

				current.value = runningReport('completed');
				await flushPromises();
				const callsAtEnd = load.mock.calls.length;
				await vi.advanceTimersByTimeAsync(10_000);

				expect(load.mock.calls.length).toBe(callsAtEnd);
				scope.stop();
			} finally {
				vi.useRealTimers();
			}
		});

		it('does not play back a session whose read ends after the scope is gone', async () => {
			vi.useFakeTimers();
			try {
				const current = ref(runningReport('running'));
				let endRead: (value: ThreadDetail) => void = () => {};
				const load = vi
					.fn<(sessionId: string) => Promise<ThreadDetail>>()
					.mockRejectedValueOnce(new Error('not yet'))
					.mockImplementationOnce(
						async () =>
							await new Promise<ThreadDetail>((resolve) => {
								endRead = resolve;
							}),
					);
				const scope = effectScope();
				const { tiles } = scope.run(() => useComparisonRunTiles(current, load))!;
				await flushPromises();

				current.value = runningReport('completed');
				await flushPromises();
				scope.stop();
				const lines = tiles.value[0].lines;
				endRead(detail());
				await flushPromises();
				await vi.advanceTimersByTimeAsync(10_000);

				expect(vi.getTimerCount()).toBe(0);
				expect(tiles.value[0].lines).toEqual(lines);
			} finally {
				vi.useRealTimers();
			}
		});

		it('reads a finished session again after a failed read', async () => {
			vi.useFakeTimers();
			try {
				const load = vi
					.fn<(sessionId: string) => Promise<ThreadDetail>>()
					.mockRejectedValueOnce(new Error('offline'))
					.mockResolvedValue(detail());
				const scope = effectScope();
				const { tiles } = scope.run(() =>
					useComparisonRunTiles(ref(runningReport('completed')), load),
				)!;
				await flushPromises();
				expect(load).toHaveBeenCalledTimes(1);

				await vi.advanceTimersByTimeAsync(2500);

				expect(load).toHaveBeenCalledTimes(2);
				expect(tiles.value[0].lines.find((line) => line.id === 'terra')).toMatchObject({
					kind: 'achieved',
					text: 'Yes, it is CET-221.',
				});
				scope.stop();
			} finally {
				vi.useRealTimers();
			}
		});

		it('says that the conversation could not be read after a few failed reads', async () => {
			vi.useFakeTimers();
			try {
				const load = vi.fn(async (): Promise<ThreadDetail> => {
					throw new Error('offline');
				});
				const scope = effectScope();
				const { tiles } = scope.run(() =>
					useComparisonRunTiles(ref(runningReport('completed')), load),
				)!;
				await flushPromises();
				await vi.advanceTimersByTimeAsync(10_000);

				expect(load).toHaveBeenCalledTimes(3);
				expect(tiles.value[0].lines.find((line) => line.id === 'terra')).toMatchObject({
					kind: 'achieved',
					text: 'agentRunTile.line.unreadable',
				});
				scope.stop();
			} finally {
				vi.useRealTimers();
			}
		});
	});
});
