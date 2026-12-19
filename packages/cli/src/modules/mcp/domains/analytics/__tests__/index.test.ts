import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { WorkflowSharingService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { ExecutionEntity, ExecutionRepository, User } from '@n8n/db';
import type { ExecutionStatus } from 'n8n-workflow';

import { analyticsActions } from '../index';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';

describe('execution analytics', () => {
	const sharing = mockInstance(WorkflowSharingService);
	const repository = mockInstance(ExecutionRepository);
	const modules = mockInstance(ModuleRegistry);
	const license = mockInstance(LicenseState);
	const call: Call = {
		user: new User(),
		ctx: {},
		signal: new AbortController().signal,
		scopes: ['execution:list'],
	};
	const catalog = new Catalog(analyticsActions());
	const range = { from: '2026-01-08T00:00:00Z', to: '2026-01-10T00:00:00Z' };
	const query = 'query_execution_trends';
	const dictionary = 'describe_execution_metrics';

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-10T12:00:00Z'));
		modules.isActive.mockReturnValue(true);
		license.isInsightsDashboardLicensed.mockReturnValue(true);
		license.isInsightsHourlyDataLicensed.mockReturnValue(false);
		license.getInsightsMaxHistory.mockReturnValue(-1);
		sharing.getSharedWorkflowIdsForScopes.mockResolvedValue(['a', 'b']);
		repository.getFindManyInWorkflowsCondition.mockReturnValue({});
		repository.find.mockResolvedValue([]);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('only offers the overview with insights:read and an active, licensed dashboard', async () => {
		const reader: Call = { ...call, scopes: ['insights:read'] };
		const name = 'get_instance_overview';
		const overview = async () =>
			await catalog.execute(reader, 'read_operation', { name, input: {} });
		await expect(
			catalog.execute(reader, 'discover_operations', { query: 'production' }),
		).resolves.toMatchObject({ operations: [{ name, risk: 'read', tool: 'read_operation' }] });
		await expect(catalog.execute(call, 'read_operation', { name, input: {} })).rejects.toThrow(
			'Operation not available',
		);
		modules.isActive.mockReturnValue(false);
		await expect(overview()).rejects.toThrow('Operation not available');
		modules.isActive.mockReturnValue(true);
		license.isInsightsDashboardLicensed.mockReturnValue(false);
		await expect(overview()).rejects.toThrow('Operation not available');
	});

	it.each([{ window: '90d' }, { limit: 11 }, { limit: 0 }, { status: 'error' }])(
		'rejects unsupported overview input %j',
		async (input) => {
			const reader: Call = { ...call, scopes: ['insights:read'] };
			await expect(
				catalog.execute(reader, 'read_operation', { name: 'get_instance_overview', input }),
			).rejects.toThrow('Invalid input');
		},
	);

	it('checks dashboard availability on every call', async () => {
		modules.isActive.mockReturnValue(false);
		await expect(catalog.execute(call, query, range)).rejects.toThrow('Operation not available');
		modules.isActive.mockReturnValue(true);
		license.isInsightsDashboardLicensed.mockReturnValue(false);
		await expect(catalog.execute(call, query, range)).rejects.toThrow('Operation not available');
	});

	it.each([
		[{ expression: 'custom' }, 'Invalid input'],
		[{ limit: 11 }, 'limit'],
		[{ window: '7d' }, 'window'],
		[{ from: range.to }, '31 days'],
		[{ to: '2026-02-10T00:00:00Z' }, '31 days'],
		[{ bucket: 'hour', to: '2026-01-15T00:00:00Z' }, '96 buckets'],
		[{ bucket: 'hour' }, 'Hourly data'],
		[{ to: '2026-01-08T01:00:00Z' }, 'Hourly data'],
		[{ from: '2026-01-08T00:00:00.0009Z' }, 'Invalid input'],
	] as const)('rejects unsupported input %j', async (options, reason) => {
		await expect(catalog.execute(call, query, { ...range, ...options })).rejects.toThrow(reason);
	});

	it('aligns rolling periods to now and checks the previous start against the license', async () => {
		await expect(catalog.execute(call, query, {})).resolves.toMatchObject({
			current: { from: '2026-01-03T12:00:00.000Z', to: '2026-01-10T12:00:00.000Z' },
		});
		license.getInsightsMaxHistory.mockReturnValue(3);
		await expect(catalog.execute(call, query, { ...range, comparePrevious: true })).rejects.toThrow(
			'licensed history',
		);
	});

	it('refuses oversized result sets rather than sampling', async () => {
		sharing.getSharedWorkflowIdsForScopes.mockResolvedValueOnce(
			Array.from({ length: 901 }, (_, i) => String(i)),
		);
		await expect(catalog.execute(call, query, range)).rejects.toThrow(
			/projectId or workflowId.*get_instance_overview/,
		);
		repository.find.mockResolvedValueOnce(
			Array<ExecutionEntity>(10_001).fill(new ExecutionEntity()),
		);
		await expect(catalog.execute(call, query, range)).rejects.toThrow(
			/Narrow the time range.*get_instance_overview/,
		);
	});

	it('counts completed runs separately and ranks increases and decreases by magnitude', async () => {
		function run(id: string, status: ExecutionStatus, latency: number | null, previous = false) {
			const startedAt = new Date(previous ? '2026-01-07T00:00:00Z' : range.from);
			const stoppedAt = latency === null ? null : new Date(startedAt.getTime() + latency);
			return Object.assign(new ExecutionEntity(), {
				id,
				status,
				startedAt,
				stoppedAt,
				workflowId: previous ? 'a' : 'b',
			});
		}
		repository.find.mockResolvedValueOnce([
			run('1', 'error', 10, true),
			run('2', 'error', 10, true),
			run('3', 'error', 10, true),
			run('4', 'crashed', null),
			run('5', 'error', 30),
			run('6', 'success', 10),
			run('7', 'success', -1),
			run('8', 'canceled', 999),
			run('9', 'waiting', null),
		]);
		await expect(
			catalog.execute(call, query, {
				...range,
				metric: 'failures',
				comparePrevious: true,
				breakdown: 'workflow',
				examples: 'slowest',
				limit: 1,
			}),
		).resolves.toMatchObject({
			current: {
				totals: {
					executions: 6,
					completed: 4,
					successes: 2,
					failures: 2,
					successRate: 0.5,
					failureRate: 0.5,
					latencySamples: 2,
					avgLatencyMs: 20,
					p50LatencyMs: 10,
					p95LatencyMs: 30,
				},
				examples: [{ executionId: '5' }, { executionId: '6' }],
			},
			delta: { failureRate: -0.5, avgLatencyMs: 10 },
			relativeChange: { failureRate: -0.5, avgLatencyMs: 1, successRate: null },
			topWorkflows: [{ workflowId: 'a', previous: 3, current: 0, delta: -3 }],
			breakdown: {
				groupCount: 2,
				groups: [{ value: 'a', series: [0, 0], previousSeries: [0, 3] }],
			},
		});
	});

	it('offers a direct read tool and a searchable dictionary only with execution:list', async () => {
		expect(catalog.tools(call)).toContainEqual(
			expect.objectContaining({ name: query, risk: 'read' }),
		);
		await expect(
			catalog.execute(call, 'discover_operations', { query: 'analytics' }),
		).resolves.toMatchObject({
			operations: [{ name: dictionary, tool: 'read_operation' }],
		});
		await expect(
			catalog.execute(call, 'read_operation', { name: dictionary, input: {} }),
		).resolves.toMatchObject({
			dataset: 'workflow',
			limits: { executions: 10000, groups: 10, examples: 5, hourly: false, historyDays: -1 },
			queryExamples: expect.arrayContaining([
				{
					tool: 'query_execution_trends',
					arguments: {
						window: '7d',
						metric: 'failureRate',
						comparePrevious: true,
						breakdown: 'workflow',
						examples: 'errors',
					},
				},
			]),
			metrics: {
				failures: expect.stringContaining('crashed'),
				failureRate: expect.stringContaining('completed'),
			},
		});
		const reader: Call = { ...call, scopes: ['execution:read'] };
		await expect(catalog.execute(reader, query, {})).rejects.toThrow('Operation not available');
		await expect(
			catalog.execute(reader, 'discover_operations', { name: dictionary }),
		).rejects.toThrow('Operation not available');
	});
});
