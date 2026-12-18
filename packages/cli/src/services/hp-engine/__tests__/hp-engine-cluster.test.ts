import type { Logger } from '@n8n/backend-common';
import type { EngineConfig } from '@n8n/config';
import { mock } from 'jest-mock-extended';

import { HpEngineClient } from '../hp-engine.client';

const NODES = ['http://hp-engine-1:8443', 'http://hp-engine-2:8443', 'http://hp-engine-3:8443'];

function makeConfig(nodeUrls: string): EngineConfig {
	return mock<EngineConfig>({
		hpEngineBaseUrl: 'http://hp-engine:8443',
		hpEngineNodeUrls: nodeUrls,
		hpEngineAdminToken: 'token',
		hpEngineTenantId: 'tenant-a',
		hpEngineTimeoutMs: 1000,
	});
}

function jsonResponse(status: number, body: unknown) {
	return new Response(JSON.stringify(body), { status });
}

describe('HpEngineClient on a clustered engine', () => {
	const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();

	beforeEach(() => {
		fetchMock.mockReset();
		global.fetch = fetchMock as unknown as typeof fetch;
	});

	it('lists the node URLs, or the base URL when the engine is not clustered', () => {
		expect(new HpEngineClient(makeConfig(` ${NODES.join(' , ')}/ `)).getNodeBaseUrls()).toEqual(
			NODES,
		);
		expect(new HpEngineClient(makeConfig('')).getNodeBaseUrls()).toEqual(['http://hp-engine:8443']);
		expect(new HpEngineClient(makeConfig('')).isClustered()).toBe(false);
	});

	it('deploys and activates a workflow on every node', async () => {
		fetchMock.mockImplementation(async () =>
			jsonResponse(200, { status: 'deployed', version_hash: 'abc', version_count: 1 }),
		);
		const client = new HpEngineClient(makeConfig(NODES.join(',')));

		const result = await client.deployWorkflowJson('wf-1', '{}');
		await client.setWorkflowActive('wf-1', true);

		const deployUrls = fetchMock.mock.calls
			.filter(([, init]) => init.method === 'POST')
			.map(([url]) => url);
		const activateUrls = fetchMock.mock.calls
			.filter(([, init]) => init.method === 'PATCH')
			.map(([url]) => url);
		expect(deployUrls).toEqual(NODES.map((n) => `${n}/_admin/deploy/wf-1`));
		expect(activateUrls).toEqual(NODES.map((n) => `${n}/_admin/workflows/wf-1`));
		expect(result.versionHash).toBe('abc');
	});

	it('succeeds when one node is down, and fails only when every node fails', async () => {
		fetchMock.mockImplementation(async (url) => {
			if (url.startsWith(NODES[1])) throw new Error('connect ECONNREFUSED');
			return jsonResponse(200, { status: 'deployed' });
		});
		const client = new HpEngineClient(makeConfig(NODES.join(',')));
		await expect(client.deployWorkflowJson('wf-1', '{}')).resolves.toMatchObject({
			status: 'deployed',
		});

		fetchMock.mockImplementation(async () => jsonResponse(500, { error: 'boom' }));
		await expect(client.deployWorkflowJson('wf-1', '{}')).rejects.toThrow(
			'wfrt-rs deployWorkflow failed (500)',
		);
	});

	it('reads lifecycle events from the node it is given', async () => {
		fetchMock.mockImplementation(async () => jsonResponse(200, { events: [], next_cursor: 7 }));
		const client = new HpEngineClient(makeConfig(NODES.join(',')));

		const batch = await client.listEvents(3, 50, NODES[2]);

		expect(fetchMock.mock.calls[0][0]).toBe(`${NODES[2]}/_admin/events?after=3&limit=50`);
		expect(batch.nextCursor).toBe(7);
	});
});

describe('HpEngineExecutionSyncService on a clustered engine', () => {
	it('keeps one cursor per node', async () => {
		const { HpEngineExecutionSyncService } = await import('../hp-engine-execution-sync.service');
		const client = mock<HpEngineClient>();
		client.isClustered.mockReturnValue(true);
		client.getNodeBaseUrls.mockReturnValue(NODES);
		client.getTenantId.mockReturnValue('tenant-a');
		client.listEvents.mockImplementation(async (_after, _limit, nodeUrl) => ({
			events: [],
			nextCursor: nodeUrl === NODES[0] ? 5 : 0,
			gapDetected: false,
		}));
		const cursors = new Map<string, string>();
		const settingsRepository = {
			findByKey: jest.fn(async (key: string) =>
				cursors.has(key) ? { key, value: cursors.get(key) } : null,
			),
			upsertByKey: jest.fn(async (key: string, value: string) => {
				cursors.set(key, value);
			}),
		};
		const service = new (
			HpEngineExecutionSyncService as unknown as new (
				...args: unknown[]
			) => { syncBatch(): Promise<boolean> }
		)(
			mock<Logger>(),
			mock(), // instanceSettings
			client,
			mock(), // dispatcher
			settingsRepository,
			mock(), // workflowRepository
			mock(), // executionPersistence
			mock(), // executionMetadataService
			mock(), // executionMetadataRepository
		);

		await service.syncBatch();

		expect(client.listEvents.mock.calls.map((c) => c[2])).toEqual(NODES);
		expect(cursors.get(`hpEngine.executionSync.cursor.tenant-a.${NODES[0]}`)).toBe('5');
		expect([...cursors.keys()]).toHaveLength(1);
	});
});
