import type { ModelUsageCallItem, WorkerStatus } from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { loadModelUsageService } from '@n8n/backend-module-model-usage';
import { PubSubEventBus } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { ExecutionsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { Scope } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { operationalActions } from '..';
import { type Call, OperationError } from '../../../operation';

import { ScalingService } from '@/scaling/scaling.service';
import { WorkerStatusService } from '@/scaling/worker-status.service.ee';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/scaling/scaling.service', () => ({ ScalingService: class {} }));
vi.mock('@/scaling/worker-status.service.ee', () => ({ WorkerStatusService: class {} }));

function caller(...scopes: Scope[]): Call {
	return {
		user: mock<Call['user']>({ id: 'reader', role: { scopes: scopes.map((slug) => ({ slug })) } }),
		ctx: {},
		scopes: [],
		signal: new AbortController().signal,
	};
}

function action(name: string) {
	const result = operationalActions().find((entry) => entry.name === name);
	if (!result) throw new Error(`Missing operation: ${name}`);
	return result;
}

const settings = mock<ModuleRegistry['settings']>();
const modules = mockInstance(ModuleRegistry, { settings });
const range = { from: '2026-06-01T00:00:00Z', to: '2026-06-04T00:00:00Z' };

beforeEach(() => {
	modules.isActive.mockReturnValue(true);
	settings.get.mockReturnValue({ enabled: true, retentionDays: 30 });
});

describe('Model usage', () => {
	it('returns daily spend and the requested breakdown without email labels', async () => {
		const { ModelUsageService } = await loadModelUsageService();
		const usage = mockInstance(ModelUsageService);
		const totals = {
			calls: 2,
			inputTokens: 30,
			cacheReadTokens: 10,
			outputTokens: 20,
			costUsd: 0.01,
			unpricedCalls: 1,
		};
		const daily = [{ date: '2026-06-02', ...totals }];
		usage.getSummary.mockResolvedValue({
			totals,
			daily,
			top: {
				user: [{ key: 'payer', label: 'payer@example.org', ...totals }],
				model: [],
				agent: [],
				workflow: [],
				credential: [],
			},
		});
		const input = { ...range, breakdown: 'user' };
		const result = await action('get_model_usage_summary').invoke(caller('modelUsage:read'), input);
		expect(result).toEqual({ totals, daily, top: { user: [{ key: 'payer', ...totals }] } });
	});

	it('pages and sorts model calls without returning session or contact details', async () => {
		const { ModelUsageService } = await loadModelUsageService();
		const usage = mockInstance(ModelUsageService);
		const item = mock<ModelUsageCallItem>({
			model: 'model-a',
			threadId: 'thread',
			userEmail: 'user@example.org',
			estimatedCostUsd: null,
		});
		usage.listCalls.mockResolvedValue({ count: 3, items: [item] });
		const input = { ...range, skip: 1, take: 1, sortBy: 'inputTokens' };
		const result = await action('list_model_usage_calls').invoke(caller('modelUsage:read'), input);
		expect(usage.listCalls).toHaveBeenCalledWith({ ...input, sortOrder: 'desc' });
		expect(result).toMatchObject({
			count: 3,
			items: [{ model: 'model-a', estimatedCostUsd: null }],
		});
		expect(result).not.toHaveProperty('items.0.threadId');
		expect(result).not.toHaveProperty('items.0.userEmail');
	});

	it.each([{ take: 0 }, { take: 101 }, { from: range.to }, { to: '2026-08-01T00:00:00Z' }])(
		'rejects an invalid page or range: %j',
		async (input) => {
			const { ModelUsageService } = await loadModelUsageService();
			Container.set(
				ModelUsageService,
				new ModelUsageService(mock(), mock({ retentionDays: 30 }), mock()),
			);
			await expect(
				action('list_model_usage_calls').invoke(caller('modelUsage:read'), { ...range, ...input }),
			).rejects.toThrow(OperationError);
		},
	);

	it.each(['module', 'capture', 'scope'])('blocks the summary without %s', async (missing) => {
		if (missing === 'module') modules.isActive.mockReturnValue(false);
		if (missing === 'capture') settings.get.mockReturnValue({ enabled: false });
		const call = missing === 'scope' ? caller() : caller('modelUsage:read');
		await expect(action('get_model_usage_summary').invoke(call, range)).rejects.toThrow(
			OperationError,
		);
	});
});

describe('Worker monitoring', () => {
	const license = mockInstance(LicenseState);
	const config = mockInstance(ExecutionsConfig);
	const queue = mockInstance(ScalingService);
	const workers = mockInstance(WorkerStatusService);
	const bus = new PubSubEventBus();
	const reader = caller('workersView:manage', 'orchestration:read');
	const event = 'response-to-get-worker-status';

	beforeEach(() => {
		config.mode = 'queue';
		license.isWorkerViewLicensed.mockReturnValue(true);
		Container.set(PubSubEventBus, bus);
	});

	it.each(['license', 'queue', 'scope', 'orchestration'])(
		'blocks monitoring without %s',
		async (missing) => {
			if (missing === 'license') license.isWorkerViewLicensed.mockReturnValue(false);
			if (missing === 'queue') config.mode = 'regular';
			let call = reader;
			if (missing === 'scope') call = caller('orchestration:read');
			if (missing === 'orchestration') call = caller('workersView:manage');
			await expect(action('get_queue_health').invoke(call, {})).rejects.toThrow(OperationError);
		},
	);

	it('reports queue failure without connection details or misleading zero counts', async () => {
		queue.pingQueue.mockRejectedValueOnce(new Error('connection details'));
		const health = await action('get_queue_health').invoke(reader, {});
		expect(health).toEqual({ reachable: false });
	});

	it('reports the active and waiting jobs across queues', async () => {
		queue.getPendingJobCounts.mockResolvedValue({ active: 2, waiting: 5 });
		const health = await action('get_queue_health').invoke(reader, {});
		expect(health).toEqual({ reachable: true, active: 2, waiting: 5 });
	});

	it('collects only matching worker responses once and removes the listener', async () => {
		workers.requestWorkerStatus.mockImplementation(async (requestingUserId) => {
			const response = mock<WorkerStatus & { requestingUserId: string }>({
				requestingUserId,
				senderId: 'a',
				poolName: 'default',
				runningJobsSummary: [{ workflowName: 'workflow' }],
				process: { uptime: 100, memory: { rss: 50, heapUsed: 5, heapTotal: 8 } },
				hostname: 'worker.example.org',
			});
			bus.emit(event, { ...response, requestingUserId: 'another', senderId: 'b' });
			bus.emit(event, response);
			bus.emit(event, response);
		});
		const snapshot = await action('get_worker_status').invoke(reader, {});
		expect(snapshot).toMatchObject({
			workers: [{ poolName: 'default', runningJobs: 1, rssBytes: 50, uptimeSeconds: 100 }],
		});
		expect(snapshot).not.toHaveProperty('workers.0.hostname');
		expect(snapshot).not.toHaveProperty('workers.0.runningJobsSummary');
		expect(bus.listenerCount(event)).toBe(0);
	});
});
