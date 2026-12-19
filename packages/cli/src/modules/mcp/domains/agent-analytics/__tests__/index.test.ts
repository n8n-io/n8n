import type { AgentExecutionPublicItemDto } from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { agentAnalytics } from '..';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';
import { analyticsActions } from '../../analytics';

import { AgentPublicRunService, AgentsService, AgentsSettingsService } from '@/modules/agents';
import { userHasScopes } from '@/permissions.ee/check-access';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));
vi.mock('@/modules/agents', () => ({
	AgentsService: class {},
	AgentsSettingsService: class {},
	AgentPublicRunService: class {},
}));

type Agent = NonNullable<Awaited<ReturnType<AgentsService['findById']>>>;

const run: AgentExecutionPublicItemDto = {
	executionId: 'exec',
	sessionId: 'session',
	status: 'error',
	source: 'public_api',
	createdAt: '2026-06-07T00:00:00Z',
	startedAt: '2026-06-07T00:00:01Z',
	stoppedAt: '2026-06-07T00:00:02Z',
	usage: { totalTokens: 40, promptTokens: 30, completionTokens: 10, cost: null },
};

describe('Agent execution trends', () => {
	const modules = mockInstance(ModuleRegistry);
	const license = mockInstance(LicenseState);
	const settings = mockInstance(AgentsSettingsService);
	const agents = mockInstance(AgentsService);
	const runs = mockInstance(AgentPublicRunService);
	const call: Call = {
		user: mock<Call['user']>({ id: 'reader' }),
		ctx: {},
		scopes: ['agent:read'],
		signal: new AbortController().signal,
	};
	const catalog = new Catalog(agentAnalytics());
	const query = async (input = {}, caller = call) =>
		await catalog.execute(caller, 'read_operation', {
			name: 'query_agent_execution_trends',
			input: { agentId: 'agent', ...input },
		});

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-06-08T00:00:00Z'));
		modules.isActive.mockReturnValue(true);
		settings.getEnabled.mockResolvedValue(true);
		agents.findById.mockResolvedValue(
			mock<Agent>({ id: 'agent', projectId: 'team', isArchived: false }),
		);
		vi.mocked(userHasScopes).mockResolvedValue(true);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('discovers both dictionaries with both grants and runs an agent example without Insights', async () => {
		const all = new Catalog([...analyticsActions(), ...agentAnalytics()]);
		const both: Call = { ...call, scopes: ['execution:list', 'agent:read'] };
		const agentMetrics = 'describe_agent_execution_metrics';
		const search = { query: 'execution analytics metric dictionary' };
		license.isInsightsDashboardLicensed.mockReturnValue(true);
		await expect(all.execute(both, 'discover_operations', search)).resolves.toMatchObject({
			operations: [{ name: 'describe_execution_metrics' }, { name: agentMetrics }],
		});
		const request = { name: agentMetrics, input: {} };
		await expect(
			all.execute({ ...call, scopes: ['execution:list'] }, 'read_operation', request),
		).rejects.toThrow('Operation not available');

		license.isInsightsDashboardLicensed.mockReturnValue(false);
		await expect(all.execute(both, 'discover_operations', search)).resolves.toMatchObject({
			operations: [{ name: agentMetrics }],
		});
		const dictionary = await all.execute(call, 'read_operation', request);
		expect(dictionary).toMatchObject({
			dataset: 'agent',
			limits: { executions: 250, groups: 8, examples: 5 },
			metrics: { errorRate: expect.stringContaining('all runs') },
		});
		const example = z.object({ tool: z.string(), arguments: z.record(z.string(), z.unknown()) });
		const [first] = z.object({ queryExamples: z.array(example) }).parse(dictionary).queryExamples;
		runs.listExecutions.mockResolvedValue({ count: 1, data: [run] });
		await expect(all.execute(call, first.tool, first.arguments)).resolves.toMatchObject({
			current: { totals: { executions: 1, totalTokens: 40 } },
		});
	});

	it('does not advertise agent metrics when agents are disabled', async () => {
		settings.getEnabled.mockResolvedValue(false);
		await expect(
			catalog.execute(call, 'read_operation', {
				name: 'describe_agent_execution_metrics',
				input: {},
			}),
		).rejects.toThrow('Agents are disabled');
	});

	it.each(['module', 'settings', 'scope', 'role', 'cancelled'])(
		'blocks unavailable reads before listing executions: %s',
		async (reason) => {
			modules.isActive.mockReturnValue(reason !== 'module');
			settings.getEnabled.mockResolvedValue(reason !== 'settings');
			vi.mocked(userHasScopes).mockResolvedValue(reason !== 'role');
			runs.listExecutions.mockResolvedValue({ count: 1, data: [run] });
			const request = query(
				{},
				{
					...call,
					scopes: reason === 'scope' ? ['agent:execute'] : call.scopes,
					signal: reason === 'cancelled' ? AbortSignal.abort() : call.signal,
				},
			);

			await expect(request).rejects.toThrow(/not available|disabled|aborted/i);
			expect(runs.listExecutions).not.toHaveBeenCalled();
		},
	);

	it.each([{ window: '1y' }, { sessionId: '' }, { limit: 500 }, { breakdown: 'sessionId' }])(
		'rejects unsupported query parameters: %j',
		async (input) => {
			await expect(query(input)).rejects.toThrow('Invalid input');
		},
	);

	it.each([
		['errors', 'exec'],
		['slowest', 'slow'],
		['most_tokens', 'large'],
		['latest', 'latest'],
	])('selects %s IDs without run content', async (examples, executionId) => {
		const latest = {
			...run,
			executionId: 'latest',
			status: 'success' as const,
			createdAt: '2026-06-07T23:00:00Z',
			message: 'private',
			timeline: ['private'],
		};
		runs.listExecutions.mockResolvedValue({
			count: 4,
			data: [
				latest,
				{ ...latest, executionId: 'slow', stoppedAt: '2026-06-07T00:00:09Z' },
				{ ...latest, executionId: 'large', usage: { ...run.usage, totalTokens: 500 } },
				run,
			],
		});

		const result = await query({ examples, breakdown: 'status' });

		expect(result).toMatchObject({
			current: {
				examples: { 0: { executionId, sessionId: 'session' } },
				breakdown: [
					{ value: 'success', executions: 3 },
					{ value: 'error', executions: 1 },
				],
			},
		});
		expect(JSON.stringify(result)).not.toContain('private');
	});

	it('limits examples and combines less frequent sources without losing their counts', async () => {
		const data = Array.from({ length: 10 }, (_, i) => ({ ...run, source: `source-${i}` }));
		runs.listExecutions.mockResolvedValue({ count: 10, data });

		const result = await query({ breakdown: 'source', status: 'error' });

		expect(runs.listExecutions).toHaveBeenCalledWith(call.user, 'agent', {
			status: 'error',
			offset: 0,
			limit: 250,
		});
		expect(result).toMatchObject({
			current: {
				examples: { length: 5 },
				breakdown: { length: 9, 8: { other: true, executions: 2 } },
			},
		});
	});

	it('compares complete periods without replacing missing measurements or zero baselines', async () => {
		runs.listExecutions.mockResolvedValue({
			count: 3,
			data: [
				run,
				{ ...run, status: 'success', stoppedAt: '2026-06-07T00:00:04Z' },
				{
					...run,
					status: 'success',
					createdAt: '2026-05-31T00:00:00Z',
					usage: { ...run.usage, totalTokens: null },
				},
			],
		});

		await expect(query({ comparePrevious: true })).resolves.toMatchObject({
			current: { totals: { p50LatencyMs: 1000 } },
			delta: { executions: 1, errorRate: 0.5, totalTokens: null },
			relativeChange: { executions: 1, errorRate: null, avgLatencyMs: 1, totalTokens: null },
		});
	});

	it('compares adjacent periods by source and marks only the period cut short by the page limit', async () => {
		const earlier = { ...run, source: null, createdAt: '2026-05-31T00:00:00Z' };
		runs.listExecutions.mockResolvedValue({
			count: 251,
			data: [
				run,
				{ ...run, source: 'chat', status: 'success', stoppedAt: '2026-06-07T00:00:04Z' },
				...Array<AgentExecutionPublicItemDto>(248).fill(earlier),
			],
		});

		const result = await query({ comparePrevious: true, breakdown: 'source' });

		expect(result).toMatchObject({
			current: {
				from: '2026-06-01T00:00:00.000Z',
				partial: false,
				totals: { executions: 2, avgLatencyMs: 2000, p95LatencyMs: 3000 },
				breakdown: [
					{ value: 'public_api', errors: 1 },
					{ value: 'chat', errors: 0 },
				],
			},
			delta: null,
			relativeChange: null,
			previous: {
				from: '2026-05-25T00:00:00.000Z',
				to: '2026-06-01T00:00:00.000Z',
				partial: true,
				totals: { executions: 248 },
				breakdown: [{ value: null, totalTokens: 9920 }],
				series: expect.arrayContaining([
					expect.objectContaining({ from: '2026-05-25T00:00:00.000Z', partial: true }),
				]),
			},
		});
	});

	it('counts visible runs by creation time and excludes missing measurements from statistics', async () => {
		const running = {
			...run,
			status: 'running' as const,
			createdAt: '2026-06-07T23:00:00Z',
			stoppedAt: null,
			usage: { ...run.usage, totalTokens: null },
		};
		runs.listExecutions.mockResolvedValue({
			count: 4,
			data: [
				{ ...run, createdAt: '2026-06-08T00:00:00Z' },
				running,
				run,
				{ ...run, createdAt: '2026-06-06T23:59:59Z' },
			],
		});

		const result = await query({ window: '24h', sessionId: 'session' });

		expect(runs.listExecutions).toHaveBeenCalledWith(call.user, 'agent', {
			offset: 0,
			limit: 250,
			sessionId: 'session',
		});
		expect(result).toMatchObject({
			current: {
				partial: false,
				totals: {
					executions: 2,
					errors: 1,
					errorRate: 0.5,
					latencySamples: 1,
					avgLatencyMs: 1000,
					p95LatencyMs: 1000,
					tokenSamples: 1,
					totalTokens: 40,
				},
				series: expect.arrayContaining([
					expect.objectContaining({ from: '2026-06-07T00:00:00.000Z', errors: 1 }),
					expect.objectContaining({
						from: '2026-06-07T01:00:00.000Z',
						executions: 0,
						errorRate: null,
					}),
					expect.objectContaining({
						from: '2026-06-07T23:00:00.000Z',
						executions: 1,
						totalTokens: null,
					}),
				]),
			},
		});
	});
});
