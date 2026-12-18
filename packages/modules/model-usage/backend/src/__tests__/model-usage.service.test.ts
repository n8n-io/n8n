import type { AgentNameLookupProxy } from '@n8n/backend-services';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type {
	CallWithNames,
	ModelUsageRepository,
} from '../database/repositories/model-usage.repository';
import { ModelUsageConfig } from '../model-usage.config';
import { ModelUsageService } from '../model-usage.service';

const day = (date: string, calls: number, costUsd: number, unpricedCalls = 0) => ({
	date,
	calls,
	unpricedCalls,
	inputTokens: calls * 10,
	outputTokens: calls,
	cacheReadTokens: 0,
	costUsd,
});

describe('ModelUsageService', () => {
	let repository: ReturnType<typeof mock<ModelUsageRepository>>;
	let agentNames: ReturnType<typeof mock<AgentNameLookupProxy>>;
	let service: ModelUsageService;

	beforeEach(() => {
		repository = mock<ModelUsageRepository>();
		repository.listCalls.mockResolvedValue({ count: 0, items: [] });
		repository.dailyTotals.mockResolvedValue([]);
		repository.totalsByGroup.mockResolvedValue([]);
		const config = new ModelUsageConfig();
		config.retentionDays = 31;
		agentNames = mock<AgentNameLookupProxy>();
		agentNames.findNamesByIds.mockResolvedValue(new Map());
		service = new ModelUsageService(repository, config, agentNames);
	});

	const range = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-17T00:00:00.000Z' };
	const page = { skip: 0, take: 25, sortBy: 'finishedAt', sortOrder: 'desc' } as const;

	describe('time range', () => {
		it('passes the range as dates', async () => {
			await service.listCalls({ ...range, ...page });

			expect(repository.listCalls).toHaveBeenCalledWith(
				{ from: new Date(range.from), to: new Date(range.to), ...page },
				{},
			);
		});

		it.each([
			['ends when it starts', range.from, range.from],
			['ends before it starts', range.to, range.from],
		])('rejects a range that %s', async (_name, from, to) => {
			const summary = service.getSummary({ from, to });

			await expect(summary).rejects.toThrow(BadRequestError);
			await expect(summary).rejects.toThrow('The time range must end after it starts');
		});

		it('accepts a range up to one day longer than the retention period, and rejects a longer one', async () => {
			// 31 days of retention: 32 days pass, one millisecond more does not.
			const from = '2026-11-15T00:00:00.000Z';

			await expect(
				service.getSummary({ from, to: '2026-12-17T00:00:00.000Z' }),
			).resolves.toBeDefined();
			await expect(service.getSummary({ from, to: '2026-12-17T00:00:00.001Z' })).rejects.toThrow(
				'The time range can be at most 31 days',
			);
		});

		it('limits a range to one year, also with a longer retention period', async () => {
			const config = new ModelUsageConfig();
			config.retentionDays = 3650;
			const longRetention = new ModelUsageService(repository, config, agentNames);
			const from = '2025-01-01T00:00:00.000Z';

			await expect(
				longRetention.getSummary({ from, to: '2026-01-02T00:00:00.000Z' }),
			).resolves.toBeDefined();
			await expect(
				longRetention.getSummary({ from, to: '2026-01-02T00:00:00.001Z' }),
			).rejects.toThrow('The time range can be at most 365 days');
		});

		it('accepts a calendar month that crosses a daylight saving change', async () => {
			// October in Berlin: 31 days and one hour.
			await expect(
				service.getSummary({ from: '2026-10-01T00:00:00+02:00', to: '2026-11-01T00:00:00+01:00' }),
			).resolves.toBeDefined();
		});
	});

	it('returns each call with its dates as text', async () => {
		const call = mock<CallWithNames>({
			callId: 'call-1',
			startedAt: new Date('2026-12-02T10:00:00.000Z'),
			finishedAt: new Date('2026-12-02T10:00:01.500Z'),
			workflowName: 'Support bot',
			credentialName: null,
			estimatedCostUsd: null,
		});
		repository.listCalls.mockResolvedValue({ count: 7, items: [call] });

		const { count, items } = await service.listCalls({ ...range, ...page });

		expect(count).toBe(7);
		expect(items[0]).toMatchObject({
			callId: 'call-1',
			startedAt: '2026-12-02T10:00:00.000Z',
			finishedAt: '2026-12-02T10:00:01.500Z',
			workflowName: 'Support bot',
			credentialName: null,
			estimatedCostUsd: null,
		});
	});

	it('sums the days into the totals, and reads the top five of each group one after another', async () => {
		repository.dailyTotals.mockResolvedValue([
			day('2026-12-01', 2, 0.5, 1),
			day('2026-12-02', 3, 0.25),
		]);
		const order: string[] = [];
		repository.totalsByGroup.mockImplementation(async ({ groupBy }) => {
			order.push(`start ${groupBy}`);
			await Promise.resolve();
			order.push(`end ${groupBy}`);
			return [{ key: `${groupBy}-1`, label: '', ...day('', 1, 0.1) }];
		});

		const summary = await service.getSummary(range);

		expect(summary.totals).toEqual({
			calls: 5,
			unpricedCalls: 1,
			inputTokens: 50,
			outputTokens: 5,
			cacheReadTokens: 0,
			costUsd: 0.75,
		});
		expect(summary.daily.map(({ date }) => date)).toEqual(['2026-12-01', '2026-12-02']);
		expect(Object.keys(summary.top)).toEqual(['workflow', 'agent', 'user', 'credential', 'model']);
		expect(repository.totalsByGroup).toHaveBeenCalledWith(
			expect.objectContaining({ groupBy: 'user', limit: 5 }),
			{},
		);
		// Never two at once: each one reads the whole range.
		expect(order).toEqual(
			['workflow', 'agent', 'user', 'credential', 'model'].flatMap((group) => [
				`start ${group}`,
				`end ${group}`,
			]),
		);
	});

	it('names the agents of the calls, and asks for each agent once', async () => {
		const call = (callId: string, agentId: string | null) =>
			mock<CallWithNames>({ callId, agentId, startedAt: null, finishedAt: new Date() });
		repository.listCalls.mockResolvedValue({
			count: 4,
			items: [call('a', 'agent-1'), call('b', 'agent-1'), call('c', 'agent-gone'), call('d', null)],
		});
		agentNames.findNamesByIds.mockResolvedValue(new Map([['agent-1', 'Support agent']]));

		const { items } = await service.listCalls({ ...range, ...page });

		expect(agentNames.findNamesByIds).toHaveBeenCalledWith(['agent-1', 'agent-gone']);
		expect(items.map(({ agentName }) => agentName)).toEqual([
			'Support agent',
			'Support agent',
			null,
			null,
		]);
	});

	it('names the top agents, and keeps an empty label for a deleted agent', async () => {
		repository.totalsByGroup.mockImplementation(async ({ groupBy }) => [
			{ key: `${groupBy}-1`, label: groupBy === 'agent' ? '' : 'Named', ...day('', 1, 0.1) },
			{ key: `${groupBy}-gone`, label: '', ...day('', 1, 0.1) },
		]);
		agentNames.findNamesByIds.mockResolvedValue(new Map([['agent-1', 'Support agent']]));

		const { top } = await service.getSummary(range);

		expect(agentNames.findNamesByIds).toHaveBeenCalledTimes(1);
		expect(top.agent.map(({ label }) => label)).toEqual(['Support agent', '']);
		expect(top.workflow.map(({ label }) => label)).toEqual(['Named', '']);
	});

	it('gives zero totals for a range without calls', async () => {
		const summary = await service.getSummary(range);

		expect(summary.totals).toEqual({
			calls: 0,
			unpricedCalls: 0,
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			costUsd: 0,
		});
		expect(summary.daily).toEqual([]);
	});
});
