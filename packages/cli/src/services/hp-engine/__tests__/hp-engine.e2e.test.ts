import type { Logger } from '@n8n/backend-common';
import { EngineConfig } from '@n8n/config';
import type { IExecutionResponse } from '@n8n/db';
import type { INodeType, IWorkflowBase, IWorkflowExecutionDataProcess } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { mock } from 'vitest-mock-extended';

import { isExecutionIdHp, type ExecutionIdHp } from '@/executions/execution-id';
import type { NodeTypes } from '@/node-types';

import { HpEngineClient } from '../hp-engine.client';
import { HpEngineCompatibilityService } from '../hp-engine-compatibility.service';
import { HpEngineDispatcher } from '../hp-engine-dispatcher.service';

const WFRT_BIN = process.env.HP_WFRT_BIN ?? '/tmp/hp-engine-bin/wfrt-rs';
const WFC_BIN = process.env.HP_WFC_BIN ?? '/tmp/hp-engine-bin/wfc-rs';
const HAS_BINARIES = existsSync(WFRT_BIN) && existsSync(WFC_BIN);

function getFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.listen(0, '127.0.0.1', () => {
			const addr = srv.address();
			if (!addr || typeof addr === 'string') {
				srv.close(() => reject(new Error('Failed to bind ephemeral port')));
				return;
			}
			const { port } = addr;
			srv.close(() => resolve(port));
		});
		srv.on('error', reject);
	});
}

async function waitForReady(client: HpEngineClient, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await client.getReady()) return;
		await new Promise((r) => setTimeout(r, 75));
	}
	throw new Error('wfrt-rs server did not become ready in time');
}

function createBaseWorkflow(overrides: Partial<IWorkflowBase>): IWorkflowBase {
	const now = new Date();
	return {
		id: 'wf-hp-e2e',
		name: 'HP E2E Workflow',
		active: true,
		isArchived: false,
		nodes: [],
		connections: {},
		createdAt: now,
		updatedAt: now,
		versionId: 'v1',
		activeVersionId: 'v1',
		...overrides,
	};
}

describe.skipIf(!HAS_BINARIES)('HP Engine (wfrt-rs) E2E integration', () => {
	let wfrtProcess: ChildProcess;
	let port: number;
	const adminToken = 'hp-e2e-test-token-0123456789abcdef0123456789abcdef';

	let engineConfig: EngineConfig;
	let nodeTypes: ReturnType<typeof mock<NodeTypes>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let compatibility: HpEngineCompatibilityService;
	let client: HpEngineClient;
	let dispatcher: HpEngineDispatcher;

	beforeAll(async () => {
		port = await getFreePort();
		wfrtProcess = spawn(
			WFRT_BIN,
			[
				'serve',
				'--port',
				String(port),
				'--host',
				'127.0.0.1',
				'--workers',
				'1',
				'--effect-threads',
				'1',
				'--durability',
				'none',
			],
			{
				env: { ...process.env, WFRT_ADMIN_TOKEN: adminToken },
				stdio: 'pipe',
			},
		);

		engineConfig = new EngineConfig();
		engineConfig.hpEngineEnabled = true;
		engineConfig.hpEngineBaseUrl = `http://127.0.0.1:${port}`;
		engineConfig.hpEngineAdminToken = adminToken;
		engineConfig.hpEngineWfcBinaryPath = WFC_BIN;
		engineConfig.hpEngineTimeoutMs = 15_000;

		nodeTypes = mock<NodeTypes>();
		nodeTypes.exists.mockImplementation((name) => name === 'n8n-nodes-acme.widget');
		logger = mock<Logger>();

		compatibility = new HpEngineCompatibilityService(engineConfig, nodeTypes, logger);
		client = new HpEngineClient(engineConfig);
		dispatcher = new HpEngineDispatcher(engineConfig, compatibility, client, logger);

		await waitForReady(client);
	}, 15_000);

	afterAll(async () => {
		if (wfrtProcess && wfrtProcess.exitCode === null) {
			await new Promise<void>((resolve) => {
				wfrtProcess.once('exit', () => resolve());
				wfrtProcess.kill('SIGTERM');
			});
		}
	});

	it('(a1) routes and runs a native manual workflow on wfrt-rs and reads back result/status', async () => {
		const workflow = createBaseWorkflow({
			id: 'wf-hp-manual-1',
			name: 'Native Manual Set',
			nodes: [
				{
					id: 'n1',
					name: 'Manual Trigger',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'n2',
					name: 'Set',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [220, 0],
					parameters: {
						mode: 'manual',
						assignments: {
							assignments: [
								{ id: 'a1', name: 'greeting', value: 'hello-from-wfrt', type: 'string' },
							],
						},
					},
				},
			],
			connections: {
				'Manual Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
			},
		});

		const processData: IWorkflowExecutionDataProcess = {
			executionMode: 'manual',
			workflowData: workflow,
			userId: 'user-1',
		};

		const executionId = await dispatcher.tryRouteAndRun(processData);
		expect(executionId).toBeDefined();
		expect(isExecutionIdHp(executionId!)).toBe(true);

		const run = await dispatcher.waitForRun(executionId as ExecutionIdHp, 'manual');
		expect(run).toBeDefined();
		expect(run?.status).toBe('success');

		// (c) Execution result & status read-back (authorized + metadata-only + unauthorized scope)
		const full = (await dispatcher.findOne(executionId as ExecutionIdHp, [workflow.id], {
			includeData: true,
		})) as IExecutionResponse | undefined;
		expect(full).toBeDefined();
		expect(full?.id).toBe(executionId);
		expect(full?.workflowId).toBe(workflow.id);
		expect(full?.status).toBe('success');
		expect(full?.mode).toBe('manual');

		const stepNames = Object.keys(full!.data.resultData.runData);
		expect(stepNames.length).toBeGreaterThan(0);
		const allJson = stepNames.flatMap(
			(name) =>
				full!.data.resultData.runData[name]?.flatMap(
					(t) => t.data?.main?.flatMap((branch) => branch?.map((item) => item.json) ?? []) ?? [],
				) ?? [],
		);
		expect(allJson).toContainEqual(expect.objectContaining({ greeting: 'hello-from-wfrt' }));

		const metaOnly = await dispatcher.findOne(executionId as ExecutionIdHp, [workflow.id], {
			includeData: false,
		});
		expect(metaOnly?.status).toBe('success');
		expect('data' in (metaOnly ?? {})).toBe(false);

		const forbidden = await dispatcher.findOne(executionId as ExecutionIdHp, ['other-wf-id']);
		expect(forbidden).toBeUndefined();
	});

	it('(a2) routes and runs a native webhook workflow on wfrt-rs and returns lastNode run data', async () => {
		const workflow = createBaseWorkflow({
			id: 'wf-hp-webhook-1',
			name: 'Native Webhook Echo',
			nodes: [
				{
					id: 'w1',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					webhookId: 'hp-echo',
					position: [0, 0],
					parameters: { path: 'hp-echo', httpMethod: 'POST', responseMode: 'lastNode' },
				},
				{
					id: 'w2',
					name: 'Set',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [220, 0],
					parameters: {
						mode: 'manual',
						assignments: {
							assignments: [
								{ id: 'a1', name: 'echoed', value: '={{ $json.body.ping }}', type: 'string' },
							],
						},
					},
				},
			],
			connections: {
				Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
			},
		});

		const executionData = createRunExecutionData({
			executionData: {
				nodeExecutionStack: [
					{
						node: workflow.nodes[0],
						data: { main: [[{ json: { body: { ping: 'pong-from-n8n-webhook' } } }]] },
						source: null,
					},
				],
			},
		});

		const executionId = await dispatcher.tryRouteAndRun({
			executionMode: 'webhook',
			workflowData: workflow,
			executionData,
		});
		expect(executionId).toBeDefined();
		expect(isExecutionIdHp(executionId!)).toBe(true);

		const run = await dispatcher.waitForRun(executionId as ExecutionIdHp, 'webhook');
		expect(run?.status).toBe('success');
		const lastNode = run?.data.resultData.lastNodeExecuted;
		expect(lastNode).toBeDefined();
		const lastOutput = run?.data.resultData.runData[lastNode!]?.[0]?.data?.main?.[0]?.[0]?.json;
		expect(lastOutput).toEqual({ echoed: 'pong-from-n8n-webhook' });

		// Also verify direct HTTP webhook endpoint on wfrt-rs
		const directRes = await fetch(`http://127.0.0.1:${port}/webhook/${workflow.id}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ping: 'pong-direct' }),
		});
		expect(directRes.status).toBe(200);
		const directBody = (await directRes.json()) as {
			status: string;
			outputs?: Record<string, unknown>;
		};
		expect(directBody.status).toBe('ok');
	});

	it('(b) detects custom/non-native nodes and falls back to n8n instead of routing to wfrt-rs', async () => {
		const customWorkflow = createBaseWorkflow({
			id: 'wf-hp-custom-fallback',
			name: 'Custom Node Workflow',
			nodes: [
				{
					id: 'n1',
					name: 'Manual Trigger',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'n2',
					name: 'Acme Widget',
					type: 'n8n-nodes-acme.widget',
					typeVersion: 1,
					position: [220, 0],
					parameters: {},
				},
			],
			connections: {
				'Manual Trigger': { main: [[{ node: 'Acme Widget', type: 'main', index: 0 }]] },
			},
		});

		const report = await compatibility.checkWorkflow(customWorkflow);
		expect(report.native).toBe(false);
		expect(report.mode).toBe('fallback');
		expect(report.fallbackNodes).toContain('Acme Widget');

		const imperativeCustomNode: INodeType = {
			description: {
				displayName: 'Acme Widget',
				name: 'n8n-nodes-acme.widget',
				group: ['transform'],
				version: 1,
				description: 'Imperative custom node',
				defaults: { name: 'Acme Widget' },
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
			},
			execute: async function () {
				return [[]];
			},
		};
		const customNodeReport = compatibility.checkCustomNode(imperativeCustomNode);
		expect(customNodeReport.native).toBe(false);
		expect(customNodeReport.mode).toBe('fallback');
		expect(customNodeReport.style).toBe('imperative');
		expect(customNodeReport.reasons).toContain('imperative_custom_node');

		// Dispatcher returns undefined so WorkflowRunner falls back to n8n's v1 execution engine
		const routedId = await dispatcher.tryRouteAndRun({
			executionMode: 'manual',
			workflowData: customWorkflow,
			userId: 'user-1',
		});
		expect(routedId).toBeUndefined();
	});
});
