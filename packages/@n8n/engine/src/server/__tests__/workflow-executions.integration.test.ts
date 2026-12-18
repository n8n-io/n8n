import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { mintIdentityToken, SharedSecretIdentityVerifier } from '../../auth';
import { UnexpectedError } from '../../common';
import {
	createDataSource,
	createStores,
	WorkflowExecution,
	WorkflowSeededStep,
	WorkflowStepExecution,
	WorkflowStepRound,
} from '../../database';
import { generateId } from '../../database/generate-id';
import {
	CancelExecutionService,
	ExecutionQueryService,
	StartExecutionService,
	type NewExecutionRecord,
	type ParentLink,
} from '../../execution';
import type { WorkflowGraph } from '../../graph';
import {
	createInMemoryWorkQueueFactory,
	type OrchestrationMessage,
	type StepMessage,
	type WorkQueuePublisher,
} from '../../queue';
import {
	LifecycleEventPublisherFactory,
	type LifecycleEventPublisher,
} from '../../lifecycle-events';
import { noopExecutionResponseSender, type ExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime } from '../../runtime';
import { startEngineServer } from '../../testing/start-engine-server';
import type { SearchExecutionsResponse, StepJournalResponse } from '../api.types';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';

const sampleGraph: WorkflowGraph = {
	nodes: [{ id: 'trigger', name: 'Manual Trigger', type: 'trigger', config: {} }],
	edges: [],
};

/** Opaque to the engine: it is stored and reported, never read into. */
const sampleWorkflow = {
	id: 'wf-1',
	name: 'Sample',
	nodes: [{ name: 'Manual Trigger' }],
	connections: {},
};

const secret = 'a'.repeat(32);

/** A well-formed cursor, to test what pairs with it rather than its own shape. */
const sampleCursor = { id: generateId(), createdAt: '2026-09-07T12:00:00.000Z' };

const authHeader = () => ({
	authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
});

describe('POST /api/workflow-executions/search (integration)', () => {
	const search = (body: object) =>
		request(url).post('/api/workflow-executions/search').set(authHeader()).send(body);
	async function start(workflowId: string) {
		const body = startBody({ workflowId });
		await request(url).post('/api/workflow-executions').set(authHeader()).send(body).expect(201);
		return body.executionId;
	}

	it('requires authentication', async () => {
		await request(url)
			.post('/api/workflow-executions/search')
			.send({ workflowIds: 'all' })
			.expect(401);
	});

	it.each([
		{},
		{ workflowIds: [] },
		{ workflowIds: [''] },
		{ workflowIds: 'all', mode: 'webhook' },
		{ workflowIds: 'all', tenantId: 'tenant' },
		{ workflowIds: 'all', unknown: true },
		{ workflowIds: 'all', limit: 101 },
		{ workflowIds: 'all', limit: 0 },
		{ workflowIds: 'all', status: [] },
		{ workflowIds: 'all', before: { id: 'bad', createdAt: 'today' } },
		{ workflowIds: Array.from({ length: 10_001 }, () => 'wf') },
		{ workflowIds: 'all', before: sampleCursor, order: { top: 'running' } },
	])('rejects an invalid search body %#', async (body) => {
		await search(body).expect(400);
	});

	// An execution reports `waiting`, so the control plane filters the list by it.
	it('accepts a search for waiting executions', async () => {
		await search({ workflowIds: 'all', status: ['waiting'] }).expect(200);
	});

	it('rejects a cursor paired with a status-first sort at the store', async () => {
		const { executionViewStore } = createStores(dataSource);
		await expect(
			executionViewStore.listExecutionViews({
				workflowIds: 'all',
				limit: 20,
				before: sampleCursor,
				order: { top: 'running' },
			}),
		).rejects.toThrow(UnexpectedError);
	});

	it('filters workflows and selects exactly the summary columns', async () => {
		const workflowId = generateId();
		const id = await start(workflowId);
		await start(generateId());
		const response = await search({ workflowIds: [workflowId], includeTotal: true }).expect(200);
		const result = response.body as SearchExecutionsResponse;
		expect(result.total).toBe(1);
		expect(result.nextCursor).toBeNull();
		expect(result.items.map((item) => item.id)).toEqual([id]);
		expect(Object.keys(result.items[0]).sort()).toEqual(
			[
				'id',
				'workflowId',
				'status',
				'mode',
				'hostMode',
				'parent',
				'errorSource',
				'createdAt',
				'updatedAt',
				'finishedAt',
			].sort(),
		);
		const { executionViewStore } = createStores(dataSource);
		const rows = await executionViewStore.listExecutionViews({
			workflowIds: [workflowId],
			limit: 20,
		});
		expect(Object.keys(rows[0]).sort()).toEqual(Object.keys(result.items[0]).sort());
	});

	it('filters by parent execution id and reports the link on each item', async () => {
		const parentId = await start(generateId());
		const awaited = { executionId: parentId, stepId: generateId(), awaited: true };
		const detached = { executionId: parentId, stepId: generateId(), awaited: false };
		const awaitedId = await startSubExecution(awaited);
		const detachedId = await startSubExecution(detached);

		const response = await search({ workflowIds: 'all', parentExecutionId: parentId }).expect(200);

		const result = response.body as SearchExecutionsResponse;
		expect(result.items.map((item) => [item.id, item.parent])).toEqual([
			[detachedId, detached],
			[awaitedId, awaited],
		]);
	});

	it('filters sub-executions in or out by whether they have a parent', async () => {
		const workflowId = generateId();
		const topLevelId = await start(workflowId);
		const subId = await startSubExecution({
			executionId: topLevelId,
			stepId: generateId(),
			awaited: true,
		});

		const subs = await search({ workflowIds: 'all', hasParent: true }).expect(200);
		const subIds = (subs.body as SearchExecutionsResponse).items.map((item) => item.id);
		expect(subIds).toContain(subId);
		expect(subIds).not.toContain(topLevelId);

		const topLevel = await search({ workflowIds: 'all', hasParent: false }).expect(200);
		const topLevelIds = (topLevel.body as SearchExecutionsResponse).items.map((item) => item.id);
		expect(topLevelIds).toContain(topLevelId);
		expect(topLevelIds).not.toContain(subId);
	});

	it('rejects a parent execution id that is not a uuid', async () => {
		await search({ workflowIds: 'all', parentExecutionId: 'parent' }).expect(400);
	});

	it('allows all for the authenticated CP', async () => {
		const id = await start(generateId());
		const response = await search({ workflowIds: 'all', includeTotal: true }).expect(200);
		const result = response.body as SearchExecutionsResponse;
		expect(result.items.map((item) => item.id)).toContain(id);
		expect(result.total).toBeGreaterThanOrEqual(1);
	});

	it('compares modes exactly and applies status filters', async () => {
		const workflowId = generateId();
		await start(workflowId);
		await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ workflowId, callerContext: { hostMode: 'webhook' } }))
			.expect(201);

		const trigger = await search({
			workflowIds: [workflowId],
			hostMode: 'trigger',
			status: ['queued'],
		}).expect(200);
		expect((trigger.body as SearchExecutionsResponse).items).toHaveLength(1);

		const webhook = await search({ workflowIds: [workflowId], hostMode: 'webhook' }).expect(200);
		expect((webhook.body as SearchExecutionsResponse).items).toHaveLength(1);
		expect((webhook.body as SearchExecutionsResponse).items[0]).toMatchObject({
			mode: 'production',
			hostMode: 'webhook',
		});

		for (const filter of [{ hostMode: 'manual' }, { status: ['completed'] }]) {
			const response = await search({
				workflowIds: [workflowId],
				...filter,
				includeTotal: true,
			}).expect(200);
			expect(response.body).toEqual({ items: [], nextCursor: null, total: 0 });
		}
	});

	it('walks equal timestamps without losing rows and keeps the total independent of the cursor', async () => {
		const workflowId = generateId();
		const ids: string[] = [];
		for (let i = 0; i < 5; i++) ids.push(await start(workflowId));
		const timestamp = '2026-09-07T12:00:00.000Z';
		await dataSource.query('UPDATE workflow_execution SET created_at = $1 WHERE workflow_id = $2', [
			timestamp,
			workflowId,
		]);
		const seen: string[] = [];
		let before: { id: string; createdAt: string } | undefined;
		for (let i = 0; i < 3; i++) {
			const response = await search({
				workflowIds: [workflowId],
				limit: 2,
				includeTotal: true,
				before,
				createdAfter: timestamp,
				createdBefore: timestamp,
			}).expect(200);
			const page = response.body as SearchExecutionsResponse;
			expect(page.total).toBe(5);
			expect(page.nextCursor !== null).toBe(i < 2);
			seen.push(...page.items.map((item) => item.id));
			before = page.nextCursor ?? undefined;
		}
		expect(seen).toEqual(ids.sort().reverse());
		expect(new Set(seen).size).toBe(5);
		const excluded = await search({
			workflowIds: [workflowId],
			createdBefore: '2026-09-07T11:59:59.999Z',
		}).expect(200);
		expect((excluded.body as SearchExecutionsResponse).items).toEqual([]);
	});
});

/** A sub-execution's record, for the store: the route drops `parent`. */
function subExecutionRecord(id: string, parent: ParentLink): NewExecutionRecord {
	return {
		id,
		workflowId: 'wf-sub',
		status: 'queued',
		mode: 'production',
		graph: { ...sampleGraph, seeded: [] },
		workflow: sampleWorkflow,
		triggerOutputs: null,
		callerContext: { hostMode: 'integrated' },
		responseExpectation: { kind: 'none' },
		parent,
		errorSource: null,
		resolveErrorWorkflowOnFailure: false,
	};
}

/** Writes through the store, because the route drops `parent`. */
async function startSubExecution(parent: ParentLink): Promise<string> {
	const id = generateId();
	await createStores(dataSource).executionStore.createExecution(subExecutionRecord(id, parent));
	return id;
}

/** The caller always mints the id, so every valid body carries one. */
const startBody = (overrides: Record<string, unknown> = {}) => ({
	workflowId: 'wf-1',
	graph: sampleGraph,
	workflow: sampleWorkflow,
	executionId: generateId(),
	callerContext: { hostMode: 'trigger' },
	...overrides,
});

let container: StartedPostgreSqlContainer;
let dataSource: DataSource;
let workQueue: WorkQueuePublisher<OrchestrationMessage>;
let stepQueue: WorkQueuePublisher<StepMessage>;
let lifecycleEventPublisher: LifecycleEventPublisher;
let responseSender: ExecutionResponseSender;
let url: string;
let stop: () => Promise<void>;

// One container for the file: both suites talk to the same schema, and each
// test gets a fresh server over it.
beforeAll(async () => {
	container = await new PostgreSqlContainer(postgresVersions.primary).start();
	dataSource = createDataSource(container.getConnectionUri());
	await dataSource.initialize();
	await dataSource.runMigrations();
}, 120_000);

beforeEach(async () => {
	workQueue = fakeWorkQueuePublisher();
	stepQueue = fakeWorkQueuePublisher();
	lifecycleEventPublisher = { publish: vi.fn(), stop: vi.fn() };
	responseSender = { send: vi.fn(), stop: vi.fn() };
	const { executionStore, stepStore, executionViewStore } = createStores(dataSource);
	({ url, stop } = await startEngineServer({
		startExecution: new StartExecutionService(
			new AllowAllAdmittance(),
			executionStore,
			stepStore,
			workQueue,
		),
		cancelExecution: new CancelExecutionService(
			executionStore,
			stepStore,
			new LifecycleEventPublisherFactory(lifecycleEventPublisher),
			responseSender,
			stepQueue,
		),
		executionQuery: new ExecutionQueryService(executionViewStore),
		identityVerifier: new SharedSecretIdentityVerifier(secret),
	}));
});

afterEach(async () => {
	if (stop) await stop();
});

afterAll(async () => {
	if (dataSource?.isInitialized) await dataSource.destroy();
	if (container) await container.stop();
});

describe('POST /api/workflow-executions (integration)', () => {
	it('creates the row under the caller-minted id, publishes execution:enqueued, returns 201', async () => {
		const body = startBody({ triggerOutputs: [[{ json: { hello: 'world' } }]] });

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(201);
		const { executionId } = response.body as { executionId: string };
		expect(executionId).toBe(body.executionId);

		const repo = dataSource.getRepository(WorkflowExecution);
		// `findOne({ where })`, not `findOneByOrFail`: the latter's overload exceeds
		// TypeScript's instantiation depth on the recursive `triggerOutputs` column type.
		const row = await repo.findOneOrFail({ where: { id: executionId } });
		expect(row.workflowId).toBe('wf-1');
		expect(row.status).toBe('queued');
		expect(row.mode).toBe('production');
		expect(row.graph).toEqual({ ...sampleGraph, seeded: [] });
		expect(row.workflow).toEqual(sampleWorkflow);
		expect(row.triggerOutputs).toEqual([[{ json: { hello: 'world' } }]]);

		expect(workQueue.publish).toHaveBeenCalledWith({ type: 'execution:enqueued', executionId });
	});

	// v4 included: the id has to be time-ordered. `undefined` covers the omitted
	// case — the engine never mints a replacement.
	it.each(['not-a-uuid', '9f1b7d0e-2c4a-4f8b-9d3e-6a5c1b2d3e4f', undefined])(
		'rejects the execution id %p with 400',
		async (executionId) => {
			const response = await request(url)
				.post('/api/workflow-executions')
				.set(authHeader())
				.send({
					workflowId: 'wf-1',
					graph: sampleGraph,
					workflow: sampleWorkflow,
					executionId,
					callerContext: { hostMode: 'trigger' },
				});

			expect(response.status).toBe(400);
			expect((response.body as { error: string }).error).toBe('invalid_request');
		},
	);

	it('stores the caller context with the row', async () => {
		const callerContext = { userId: 'user-1', projectId: 'project-1', hostMode: 'webhook' };
		const body = startBody({ callerContext });

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(201);
		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: body.executionId } });
		expect(row.callerContext).toEqual(callerContext);
	});

	it('stores the response expectation with the row', async () => {
		const body = startBody({ responseExpectation: { kind: 'stepResponse' } });

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(201);
		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: body.executionId } });
		expect(row.responseExpectation).toEqual({ kind: 'stepResponse' });
	});

	it('stores the expectation none when the body has no response expectation', async () => {
		const body = startBody();

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(201);
		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: body.executionId } });
		expect(row.responseExpectation).toEqual({ kind: 'none' });
	});

	it.each([{ kind: 'chunks' }, { kind: 'none', extra: true }, 'none'])(
		'rejects the response expectation %j with 400',
		async (responseExpectation) => {
			const response = await request(url)
				.post('/api/workflow-executions')
				.set(authHeader())
				.send(startBody({ responseExpectation }));

			expect(response.status).toBe(400);
			expect((response.body as { error: string }).error).toBe('invalid_request');
		},
	);

	it('ignores a parent link in the body, so a caller over HTTP cannot claim a parent', async () => {
		const body = startBody({
			parent: { executionId: generateId(), stepId: generateId(), awaited: true },
		});

		await request(url).post('/api/workflow-executions').set(authHeader()).send(body).expect(201);

		const { executionStore } = createStores(dataSource);
		expect((await executionStore.loadExecution(body.executionId)).parent).toBeNull();
	});

	it('stores the lifecycle event subscription with the row', async () => {
		const body = startBody({ lifecycleEventSubscription: { kind: 'all' } });

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(201);
		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: body.executionId } });
		expect(row.lifecycleEventSubscription).toEqual({ kind: 'all' });
	});

	it('stores no subscription when the body has no lifecycle event subscription', async () => {
		const body = startBody();

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(201);
		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: body.executionId } });
		expect(row.lifecycleEventSubscription).toBeNull();
	});

	it.each([{ kind: 'some' }, { kind: 'all', extra: true }, 'all'])(
		'rejects the lifecycle event subscription %j with 400',
		async (lifecycleEventSubscription) => {
			const response = await request(url)
				.post('/api/workflow-executions')
				.set(authHeader())
				.send(startBody({ lifecycleEventSubscription }));

			expect(response.status).toBe(400);
			expect((response.body as { error: string }).error).toBe('invalid_request');
		},
	);

	it('cancels without an announcement when the caller did not subscribe', async () => {
		const body = startBody();
		await request(url).post('/api/workflow-executions').set(authHeader()).send(body).expect(201);

		await request(url)
			.post(`/api/workflow-executions/${body.executionId}/cancel`)
			.set(authHeader())
			.expect(200);

		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});

	it('rejects a body without a caller context with 400', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ callerContext: undefined }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('rejects a caller context without a host mode with 400', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ callerContext: { userId: 'user-1' } }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('rejects a caller context with a key it does not know with 400', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ callerContext: { user: 'user-1' } }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('rejects an invalid body with 400', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send({ workflowId: 'wf-1' }); // missing graph

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it.each([
		['absent', undefined],
		['not an object', 'a workflow'],
		['an array', []],
	])('rejects a workflow that is %s with 400', async (_case, workflow) => {
		const body = startBody();
		if (workflow === undefined) delete (body as { workflow?: unknown }).workflow;
		else (body as { workflow?: unknown }).workflow = workflow;

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('rejects a bare-object triggerOutputs with 400 (the legacy, dropped shape)', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ triggerOutputs: { hello: 'world' } }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it.each([['str'], [42]])('rejects triggerOutputs %p with 400', async (triggerOutputs) => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ triggerOutputs }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('rejects an empty-array triggerOutputs with 400 (send null or omit for "no payload")', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ triggerOutputs: [] }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('rejects a triggerOutputs with more slots than the cap with 400', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ triggerOutputs: Array.from({ length: 102 }, () => []) }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('stores the seeded outputs beside the row and marks the node in the graph', async () => {
		const seededSteps = { a: [[[{ json: { reused: true } }]]] };
		const body = startBody({
			graph: {
				nodes: [
					{ id: 'trigger', name: 'T', type: 'trigger' },
					{ id: 'a', name: 'A', type: 'v1-node' },
				],
				edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 }],
			},
			seededSteps,
		});

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(201);
		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: body.executionId } });
		expect(row.graph.seeded).toEqual(['a']);
		const seeded = await dataSource
			.getRepository(WorkflowSeededStep)
			.find({ where: { executionId: body.executionId } });
		expect(seeded).toEqual([
			{ executionId: body.executionId, nodeId: 'a', iteration: 0, outputs: seededSteps.a[0] },
		]);
	});

	it('rejects a seeded step for a node outside the graph with 400, creating nothing', async () => {
		const body = startBody({ seededSteps: { ghost: [[]] } });

		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(body);

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_graph');
		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOne({ where: { id: body.executionId } });
		expect(row).toBeNull();
	});

	it('rejects a graph without a trigger with 400, creating nothing', async () => {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ graph: { nodes: [{ id: 'a', name: 'A', type: 'v1-node' }], edges: [] } }));

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_graph');
		expect(workQueue.publish).not.toHaveBeenCalled();
	});

	it('rejects a back-edge to a node that cannot loop with 400, creating nothing', async () => {
		// only a batch node knows how to advance a loop, so this can never run
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send({
				...startBody(),
				graph: {
					nodes: [
						{ id: 'trigger', name: 'T', type: 'trigger' },
						{ id: 'a', name: 'A', type: 'v1-node' },
					],
					edges: [
						{ from: 'trigger', to: 'a' },
						{ from: 'a', to: 'trigger', isBackEdge: true },
					],
				},
			});

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_graph');
		expect(workQueue.publish).not.toHaveBeenCalled();
	});

	it('rejects a nested loop with 501, creating nothing', async () => {
		// coherent, but the engine does not run it yet
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send({
				...startBody(),
				graph: {
					nodes: [
						{ id: 'trigger', name: 'T', type: 'trigger' },
						{ id: 'outer', name: 'Outer', type: 'batch', config: { batchSize: 1 } },
						{ id: 'inner', name: 'Inner', type: 'batch', config: { batchSize: 1 } },
						{ id: 'x', name: 'X', type: 'v1-node' },
						{ id: 'tail', name: 'Tail', type: 'v1-node' },
						{ id: 'done', name: 'Done', type: 'v1-node' },
					],
					edges: [
						{ from: 'trigger', to: 'outer' },
						{ from: 'outer', to: 'inner', outputIndex: 1 },
						{ from: 'inner', to: 'x', outputIndex: 1 },
						{ from: 'x', to: 'inner', isBackEdge: true },
						{ from: 'inner', to: 'tail', outputIndex: 0 },
						{ from: 'tail', to: 'outer', isBackEdge: true },
						{ from: 'outer', to: 'done', outputIndex: 0 },
					],
				},
			});

		expect(response.status).toBe(501);
		expect((response.body as { error: string }).error).toBe('unimplemented');
		expect(workQueue.publish).not.toHaveBeenCalled();
	});
});

describe('POST /api/workflow-executions/search/latest (integration)', () => {
	const findLatest = (body: object) =>
		request(url).post('/api/workflow-executions/search/latest').set(authHeader()).send(body);
	async function start(workflowId: string) {
		const body = startBody({ workflowId });
		await request(url).post('/api/workflow-executions').set(authHeader()).send(body).expect(201);
		return body.executionId;
	}

	it('requires authentication', async () => {
		await request(url)
			.post('/api/workflow-executions/search/latest')
			.send({ workflowIds: 'all' })
			.expect(401);
	});

	it.each([
		{},
		{ workflowIds: [] },
		{ workflowIds: 'all', status: [] },
		{ workflowIds: 'all', limit: 1 },
		{ workflowIds: 'all', before: sampleCursor },
		{ workflowIds: 'all', includeTotal: true },
		{ workflowIds: 'all', unknown: true },
	])('rejects an invalid body %#', async (body) => {
		await findLatest(body).expect(400);
	});

	it('returns the newest matching execution with its steps', async () => {
		const workflowId = generateId();
		await start(workflowId);
		const newest = await start(workflowId);
		await start(generateId());

		const response = await findLatest({ workflowIds: [workflowId], status: ['queued'] }).expect(
			200,
		);

		expect(response.body).toMatchObject({
			id: newest,
			workflowId,
			status: 'queued',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			steps: [],
		});
	});

	it('returns the newest sub-execution of a parent execution', async () => {
		const parentId = await start(generateId());
		await startSubExecution({ executionId: parentId, stepId: generateId(), awaited: true });
		const newest = await startSubExecution({
			executionId: parentId,
			stepId: generateId(),
			awaited: false,
		});
		await start(generateId());

		const response = await findLatest({ workflowIds: 'all', parentExecutionId: parentId }).expect(
			200,
		);

		expect(response.body).toMatchObject({ id: newest });
	});

	it('returns 404 not_found when nothing matches', async () => {
		const workflowId = generateId();
		await start(workflowId);

		const response = await findLatest({ workflowIds: [workflowId], status: ['completed'] });

		expect(response.status).toBe(404);
		expect((response.body as { error: string }).error).toBe('not_found');
	});
});

describe('GET /api/workflow-executions/:id (integration)', () => {
	async function createExecution(): Promise<string> {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(
				startBody({
					triggerOutputs: [[{ json: { hello: 'world' } }]],
					callerContext: { hostMode: 'webhook' },
				}),
			);
		return (response.body as { executionId: string }).executionId;
	}

	it('returns the host mode with the persisted execution data', async () => {
		const executionId = await createExecution();

		const response = await request(url)
			.get(`/api/workflow-executions/${executionId}`)
			.set(authHeader());

		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({
			id: executionId,
			workflowId: 'wf-1',
			status: 'queued',
			mode: 'production',
			hostMode: 'webhook',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			parent: null,
			errorSource: null,
			finishedAt: null,
		});
		expect(response.body).not.toHaveProperty('steps');
		const body = response.body as { createdAt: string; updatedAt: string };
		expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
		expect(new Date(body.updatedAt).toISOString()).toBe(body.updatedAt);
	});

	it('reports the parent link of a sub-execution', async () => {
		const parent = { executionId: await createExecution(), stepId: generateId(), awaited: true };
		const subExecutionId = await startSubExecution(parent);

		const response = await request(url)
			.get(`/api/workflow-executions/${subExecutionId}`)
			.set(authHeader());

		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ id: subExecutionId, parent });
	});

	it('returns 404 not_found for an unknown execution id', async () => {
		const response = await request(url)
			.get('/api/workflow-executions/00000000-0000-0000-0000-000000000000')
			.set(authHeader());

		expect(response.status).toBe(404);
		expect((response.body as { error: string }).error).toBe('not_found');
	});

	it('returns 400 invalid_request for a non-uuid id', async () => {
		const response = await request(url)
			.get('/api/workflow-executions/not-a-uuid')
			.set(authHeader());

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('returns the trigger step with its outputs in the slot shape the POST supplied', async () => {
		// A trigger-only graph runs to completion with no executor needed, so
		// this waits on a real orchestration queue to see the trigger step land.
		let done!: () => void;
		const finished = new Promise<void>((resolve) => (done = resolve));
		const runtime = createEngineRuntime({
			dataSource,
			admittance: new AllowAllAdmittance(),
			identityVerifier: new SharedSecretIdentityVerifier(secret),
			responseSender: noopExecutionResponseSender,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: ({ executionStore }) => {
				const finishExecution = executionStore.finishExecution.bind(executionStore);
				vi.spyOn(executionStore, 'finishExecution').mockImplementation(async (id, status) => {
					const recorded = await finishExecution(id, status);
					done();
					return recorded;
				});
				return {};
			},
		});
		runtime.start();

		const postResponse = await request(runtime.app)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ triggerOutputs: [[{ json: { hello: 'world' } }]] }));
		const { executionId } = postResponse.body as { executionId: string };
		await finished;

		const response = await request(runtime.app)
			.get(`/api/workflow-executions/${executionId}`)
			.query({ includeSteps: 'true' })
			.set(authHeader());
		await runtime.stop();

		expect(response.status).toBe(200);
		const { steps } = response.body as { steps: Array<Record<string, unknown>> };
		expect(steps).toHaveLength(1);
		expect(steps[0]).toMatchObject({
			nodeId: 'trigger',
			iteration: 0,
			status: 'completed',
			outputs: [[{ json: { hello: 'world' } }]],
			error: null,
		});
	});

	it('returns an empty step list for an execution that has run nothing yet', async () => {
		const executionId = await createExecution();

		const response = await request(url)
			.get(`/api/workflow-executions/${executionId}`)
			.query({ includeSteps: 'true' })
			.set(authHeader());

		expect(response.status).toBe(200);
		expect((response.body as { steps: unknown[] }).steps).toEqual([]);
		// The steps are aggregated into the execution row, so the execution's own
		// columns still have to come back beside them.
		expect(response.body).toMatchObject({ graph: sampleGraph, workflow: sampleWorkflow });
	});

	it('returns 404 not_found for an unknown execution id even when steps are asked for', async () => {
		const response = await request(url)
			.get('/api/workflow-executions/00000000-0000-0000-0000-000000000000')
			.query({ includeSteps: 'true' })
			.set(authHeader());

		expect(response.status).toBe(404);
		expect((response.body as { error: string }).error).toBe('not_found');
	});

	it('returns 400 invalid_request for a misspelled query key', async () => {
		const executionId = await createExecution();

		// Stripping it would answer 200 with no steps, which reads the same as an
		// execution that ran none.
		const response = await request(url)
			.get(`/api/workflow-executions/${executionId}`)
			.query({ includeStep: 'true' })
			.set(authHeader());

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('returns 400 invalid_request for an includeSteps value that is not a boolean', async () => {
		const executionId = await createExecution();

		const response = await request(url)
			.get(`/api/workflow-executions/${executionId}`)
			.query({ includeSteps: 'yes' })
			.set(authHeader());

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});
});

describe('GET /api/workflow-executions/:id/steps/:stepId (integration)', () => {
	async function createExecution(): Promise<string> {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ callerContext: { hostMode: 'manual' }, mode: 'manual' }));
		return (response.body as { executionId: string }).executionId;
	}

	async function createStep(step: Partial<WorkflowStepExecution>): Promise<string> {
		const stepRepo = dataSource.getRepository(WorkflowStepExecution);
		const { id } = await stepRepo.save(stepRepo.create({ iteration: 0, ...step }));
		return id;
	}

	const getStep = (executionId: string, stepId: string) =>
		request(url).get(`/api/workflow-executions/${executionId}/steps/${stepId}`).set(authHeader());

	it('returns the step as the full read reports it', async () => {
		const executionId = await createExecution();
		const stepId = await createStep({
			executionId,
			nodeId: 'a',
			status: 'completed',
			outputs: [[{ json: { hello: 'world' } }]],
		});

		const response = await getStep(executionId, stepId);
		const full = await request(url)
			.get(`/api/workflow-executions/${executionId}`)
			.query({ includeSteps: 'true' })
			.set(authHeader());

		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({
			id: stepId,
			nodeId: 'a',
			kind: 'graph',
			status: 'completed',
			outputs: [[{ json: { hello: 'world' } }]],
			error: null,
		});
		expect((full.body as { steps: unknown[] }).steps).toEqual([response.body]);
	});

	it('returns 404 not_found for a step of another execution', async () => {
		const executionId = await createExecution();
		const stepId = await createStep({
			executionId: await createExecution(),
			nodeId: 'a',
			status: 'running',
		});

		const response = await getStep(executionId, stepId);

		expect(response.status).toBe(404);
		expect((response.body as { error: string }).error).toBe('not_found');
	});

	it.each([
		['execution id', 'not-a-uuid', generateId()],
		['step id', generateId(), 'not-a-uuid'],
	])('returns 400 invalid_request for a non-uuid %s', async (_name, executionId, stepId) => {
		const response = await getStep(executionId, stepId);

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});
});

describe('GET /api/workflow-executions/:id/steps/:stepId/journal (integration)', () => {
	async function createExecution(): Promise<string> {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ callerContext: { hostMode: 'manual' }, mode: 'manual' }));
		return (response.body as { executionId: string }).executionId;
	}

	async function createStep(executionId: string, nodeId = 'agent'): Promise<string> {
		const stepRepo = dataSource.getRepository(WorkflowStepExecution);
		const { id } = await stepRepo.save(
			stepRepo.create({ executionId, nodeId, iteration: 0, status: 'running' }),
		);
		return id;
	}

	async function addRound(executionId: string, stepId: string, round: number): Promise<void> {
		const rounds = dataSource.getRepository(WorkflowStepRound);
		await rounds.save(rounds.create({ stepId, executionId, round, actions: [], payload: {} }));
	}

	const getJournal = (executionId: string, stepId: string, query: Record<string, string>) =>
		request(url)
			.get(`/api/workflow-executions/${executionId}/steps/${stepId}/journal`)
			.query(query)
			.set(authHeader());

	const payloadsOf = (body: unknown) =>
		(body as StepJournalResponse).entries.map(({ payload }) => payload);

	it('returns the entries of one attempt, in the order of the writes, and of one round when asked', async () => {
		const executionId = await createExecution();
		const stepId = await createStep(executionId);
		const otherStepId = await createStep(executionId, 'other');
		const { stepJournalStore } = createStores(dataSource);
		await stepJournalStore.appendEntries(executionId, stepId, 1, [{ call: 1 }, { call: 2 }]);
		await stepJournalStore.appendEntries(executionId, otherStepId, 1, [{ call: 'other' }]);
		await addRound(executionId, stepId, 0);
		await stepJournalStore.appendEntries(executionId, stepId, 1, [{ call: 3 }]);
		await stepJournalStore.appendEntries(executionId, stepId, 2, [{ call: 4 }]);

		const all = await getJournal(executionId, stepId, { attempt: '1' });
		const round = await getJournal(executionId, stepId, { attempt: '1', round: '1' });

		expect(all.status).toBe(200);
		expect(payloadsOf(all.body)).toEqual([{ call: 1 }, { call: 2 }, { call: 3 }]);
		expect((all.body as StepJournalResponse).entries[0]).toEqual({
			id: expect.any(String),
			stepId,
			attempt: 1,
			round: 0,
			payload: { call: 1 },
			createdAt: expect.any(String),
		});
		expect(round.status).toBe(200);
		expect(payloadsOf(round.body)).toEqual([{ call: 3 }]);
	});

	it('returns an empty list when no entry matches', async () => {
		const executionId = await createExecution();
		const stepId = await createStep(executionId);

		const response = await getJournal(executionId, stepId, { attempt: '1' });

		expect(response.status).toBe(200);
		expect(response.body).toEqual({ entries: [] });
	});

	it.each([
		['without an attempt', {}],
		['with an attempt of 0', { attempt: '0' }],
		['with an attempt that is not a number', { attempt: 'one' }],
		['with a negative round', { attempt: '1', round: '-1' }],
		['with a query key it does not know', { attempt: '1', rounds: '1' }],
	])('returns 400 invalid_request for a query %s', async (_name, query) => {
		const response = await getJournal(generateId(), generateId(), query);

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});

	it('returns 400 invalid_request for a non-uuid step id', async () => {
		const response = await getJournal(generateId(), 'not-a-uuid', { attempt: '1' });

		expect(response.status).toBe(400);
		expect((response.body as { error: string }).error).toBe('invalid_request');
	});
});

describe('GET /api/workflow-executions/:id/progress (integration)', () => {
	async function createExecution(): Promise<string> {
		const response = await request(url)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send(startBody({ callerContext: { hostMode: 'manual' }, mode: 'manual' }));
		return (response.body as { executionId: string }).executionId;
	}

	async function createStep(step: Partial<WorkflowStepExecution>): Promise<string> {
		const stepRepo = dataSource.getRepository(WorkflowStepExecution);
		const { id } = await stepRepo.save(stepRepo.create({ iteration: 0, ...step }));
		return id;
	}

	const getProgress = (executionId: string) =>
		request(url).get(`/api/workflow-executions/${executionId}/progress`).set(authHeader());

	it('reports where each step stands, without the graph, the workflow or a step payload', async () => {
		const executionId = await createExecution();
		const completed = await createStep({
			executionId,
			nodeId: 'a',
			status: 'completed',
			outputs: [[{ json: { secret: 'value' } }]],
		});
		const running = await createStep({ executionId, nodeId: 'b', status: 'running' });
		const subExecutionId = await startSubExecution({
			executionId,
			stepId: running,
			awaited: true,
		});

		const response = await getProgress(executionId);

		expect(response.status).toBe(200);
		const body = response.body as { createdAt: string; steps: Array<Record<string, unknown>> };
		expect(body).toEqual({
			id: executionId,
			workflowId: 'wf-1',
			status: 'queued',
			createdAt: expect.any(String),
			finishedAt: null,
			steps: [
				{
					id: completed,
					nodeId: 'a',
					iteration: 0,
					status: 'completed',
					createdAt: expect.any(String),
					updatedAt: expect.any(String),
				},
				{
					id: running,
					nodeId: 'b',
					iteration: 0,
					status: 'running',
					createdAt: expect.any(String),
					updatedAt: expect.any(String),
				},
			],
			subExecutions: [{ executionId: subExecutionId, workflowId: 'wf-sub', stepId: running }],
		});
		expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
	});

	it('does not report the error of a failed step', async () => {
		const executionId = await createExecution();
		await createStep({
			executionId,
			nodeId: 'failing',
			status: 'failed',
			error: { name: 'NodeOperationError', message: 'It broke' },
		});

		const response = await getProgress(executionId);

		expect(response.status).toBe(200);
		expect(JSON.stringify(response.body)).not.toContain('It broke');
	});

	it('returns 404 not_found for an unknown execution id', async () => {
		const response = await getProgress('00000000-0000-0000-0000-000000000000');

		expect(response.status).toBe(404);
		expect(response.body).toEqual({ error: 'not_found' });
	});

	// The two reads build their steps in two queries. A new kind of step must
	// reach both, or the editor shows other runs than the full read.
	it('reports the same steps and sub-executions as the full read', async () => {
		const executionId = await createExecution();
		const loop = await createStep({ executionId, nodeId: 'loop', status: 'completed' });
		await createStep({ executionId, nodeId: 'loop', iteration: 1, status: 'failed' });
		for (const status of ['running', 'waiting', 'queued', 'skipped', 'cancelled'] as const) {
			await createStep({ executionId, nodeId: status, status });
		}
		await createStep({
			executionId,
			nodeId: 'loop',
			kind: 'spawned',
			declaringStepId: loop,
			round: 0,
			position: 0,
			status: 'completed',
		});
		await startSubExecution({ executionId, stepId: loop, awaited: true });

		const progress = await getProgress(executionId).expect(200);
		const full = await request(url)
			.get(`/api/workflow-executions/${executionId}`)
			.query({ includeSteps: 'true' })
			.set(authHeader())
			.expect(200);

		type Body = { steps: Array<Record<string, unknown>>; subExecutions: unknown[] };
		const { steps: fullSteps, subExecutions } = full.body as Body;
		const progressBody = progress.body as Body;
		// The full read also reports the spawned step. The progress read reports
		// the graph steps only, because it has no workflow to name a tool from.
		// The steps can have the same creation time, so do not examine the order
		// of the graph steps against the spawned step.
		expect(fullSteps.map(({ kind }) => kind).sort()).toEqual([
			...Array(7).fill('graph'),
			'spawned',
		]);
		expect(progressBody.steps).toHaveLength(7);
		expect(progressBody.steps).toEqual(
			fullSteps
				.filter(({ kind }) => kind === 'graph')
				.map(({ id, nodeId, iteration, status, createdAt, updatedAt }) => ({
					id,
					nodeId,
					iteration,
					status,
					createdAt,
					updatedAt,
				})),
		);
		expect(progressBody.subExecutions).toEqual(subExecutions);
	});
});

describe('POST /api/workflow-executions/:id/cancel (integration)', () => {
	const cancel = (id: string) =>
		request(url).post(`/api/workflow-executions/${id}/cancel`).set(authHeader());
	/**
	 * Started expecting the run end, so a cancel owes the caller an `ended`
	 * response, and subscribed, so it announces the cancel.
	 */
	async function start() {
		const body = startBody({
			responseExpectation: { kind: 'runEnd' },
			lifecycleEventSubscription: { kind: 'all' },
		});
		await request(url).post('/api/workflow-executions').set(authHeader()).send(body).expect(201);
		return body.executionId;
	}

	it('requires authentication', async () => {
		await request(url).post(`/api/workflow-executions/${generateId()}/cancel`).expect(401);
	});

	it('rejects an id that is not a uuid', async () => {
		await cancel('not-a-uuid').expect(400);
	});

	it('answers 404 for an unknown execution', async () => {
		const response = await cancel(generateId()).expect(404);
		expect(response.body).toEqual({ error: 'not_found' });
	});

	it('cancels a queued execution and its pending steps, and tells the caller', async () => {
		const executionId = await start();
		const stepRepo = dataSource.getRepository(WorkflowStepExecution);
		const queued = await stepRepo.save(
			stepRepo.create({ executionId, nodeId: 'a', iteration: 0, status: 'queued' }),
		);
		const waiting = await stepRepo.save(
			stepRepo.create({
				executionId,
				nodeId: 'b',
				iteration: 0,
				status: 'waiting',
				waitDeclaration: { resumeBinding: 'execution' },
			}),
		);

		const response = await cancel(executionId).expect(200);

		const row = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: executionId } });
		expect(row.status).toBe('cancelled');
		expect(row.finishedAt).toBeInstanceOf(Date);
		// the time the row records, so a caller can show when the run stopped
		expect(response.body).toEqual({
			executionId,
			status: 'cancelled',
			finishedAt: row.finishedAt?.toISOString(),
		});
		for (const step of [queued, waiting]) {
			expect((await stepRepo.findOneOrFail({ where: { id: step.id } })).status).toBe('cancelled');
		}
		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'execution:cancelled',
			executionId,
			workflowId: 'wf-1',
			at: expect.any(String),
		});
		expect(responseSender.send).toHaveBeenCalledExactlyOnceWith({
			type: 'ended',
			executionId,
			workflowId: 'wf-1',
			status: 'cancelled',
			lastStep: null,
		});
	});

	it('cancels the live sub-executions of the execution, and their sub-executions', async () => {
		const executionId = await start();
		const { executionStore } = createStores(dataSource);
		const subExecution = generateId();
		const subSubExecution = generateId();
		const ended = generateId();
		await executionStore.createExecution({
			...subExecutionRecord(subExecution, { executionId, stepId: generateId(), awaited: false }),
			status: 'running',
			// Subscribed, like the parent, so the cascade announces each cancel.
			lifecycleEventSubscription: { kind: 'all' },
		});
		await executionStore.createExecution({
			...subExecutionRecord(subSubExecution, {
				executionId: subExecution,
				stepId: generateId(),
				awaited: true,
			}),
			status: 'waiting',
			lifecycleEventSubscription: { kind: 'all' },
		});
		await executionStore.createExecution({
			...subExecutionRecord(ended, { executionId, stepId: generateId(), awaited: true }),
			status: 'completed',
		});

		await cancel(executionId).expect(200);

		const repo = dataSource.getRepository(WorkflowExecution);
		for (const id of [executionId, subExecution, subSubExecution]) {
			expect((await repo.findOneOrFail({ where: { id } })).status).toBe('cancelled');
		}
		expect((await repo.findOneOrFail({ where: { id: ended } })).status).toBe('completed');
		expect(
			vi.mocked(lifecycleEventPublisher.publish).mock.calls.map(([event]) => event.executionId),
		).toEqual([executionId, subExecution, subSubExecution]);
	});

	it('resumes the parent step with a cancelled cause when a sub-execution is cancelled on its own', async () => {
		const parentId = await start();
		const stepRepo = dataSource.getRepository(WorkflowStepExecution);
		const subExecutionId = generateId();
		const waiting = await stepRepo.save(
			stepRepo.create({
				executionId: parentId,
				nodeId: 'call',
				iteration: 0,
				status: 'waiting',
				waitDeclaration: { subExecutionId },
			}),
		);
		await createStores(dataSource).executionStore.createExecution({
			...subExecutionRecord(subExecutionId, {
				executionId: parentId,
				stepId: waiting.id,
				awaited: true,
			}),
			status: 'running',
		});

		await cancel(subExecutionId).expect(200);

		const step = await stepRepo.findOneOrFail({ where: { id: waiting.id } });
		expect(step.status).toBe('queued');
		expect(step.resumeCause).toEqual({
			kind: 'subExecution',
			executionId: subExecutionId,
			status: 'cancelled',
			error: {
				name: 'ExecutionCancelledError',
				message: `Execution ${subExecutionId} was cancelled`,
			},
		});
		expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:ready',
			executionId: parentId,
			stepId: waiting.id,
		});
		// The parent itself was not cancelled.
		const parent = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: parentId } });
		expect(parent.status).toBe('queued');
	});

	it('answers a repeated cancel the same way, announcing nothing more', async () => {
		const executionId = await start();
		const first = await cancel(executionId).expect(200);

		const repeat = await cancel(executionId).expect(200);

		// the same time as well: the row's, not a reading taken on the repeat
		expect(repeat.body).toEqual(first.body);
		expect(first.body).toMatchObject({ executionId, status: 'cancelled' });
		expect(lifecycleEventPublisher.publish).toHaveBeenCalledTimes(1);
	});

	it('refuses to cancel an execution that has ended', async () => {
		const executionId = await start();
		await dataSource
			.getRepository(WorkflowExecution)
			.update({ id: executionId }, { status: 'completed', finishedAt: new Date() });

		const response = await cancel(executionId).expect(409);

		expect(response.body).toEqual({
			error: 'not_cancellable',
			reason: 'The execution has already completed',
			details: { status: 'completed' },
		});
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});
});
