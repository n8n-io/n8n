import type { Logger } from '@n8n/backend-common';
import { EngineConfig } from '@n8n/config';
import type { IExecutionResponse } from '@n8n/db';
import type { IWorkflowBase, IWorkflowExecutionDataProcess } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { mock } from 'vitest-mock-extended';

import { isExecutionIdHp, type ExecutionIdHp } from '@/executions/execution-id';
import type { NodeTypes } from '@/node-types';

import { HpEngineClient, HpEngineRequestError } from '../hp-engine.client';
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

function rawHttpRequest(
	port: number,
	method: string,
	urlPath: string,
	headersList: Array<[string, string]>,
	body?: string,
): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const socket = connect(port, '127.0.0.1', () => {
			const buf = body ? Buffer.from(body, 'utf8') : Buffer.alloc(0);
			let req = `${method} ${urlPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n`;
			for (const [k, v] of headersList) {
				req += `${k}: ${v}\r\n`;
			}
			if (buf.length > 0) {
				req += `Content-Length: ${buf.length}\r\n`;
			}
			req += '\r\n';
			socket.write(req);
			if (buf.length > 0) socket.write(buf);
		});
		const chunks: Buffer[] = [];
		socket.on('data', (chunk) => chunks.push(chunk));
		socket.on('end', () => {
			const raw = Buffer.concat(chunks).toString('utf8');
			const [head, ...rest] = raw.split('\r\n\r\n');
			const statusLine = head.split('\r\n')[0] ?? '';
			const status = Number.parseInt(statusLine.split(' ')[1] ?? '0', 10);
			resolve({ status, body: rest.join('\r\n\r\n') });
		});
		socket.on('error', reject);
	});
}

function createBaseWorkflow(overrides: Partial<IWorkflowBase>): IWorkflowBase {
	const now = new Date();
	return {
		id: 'shared-wf',
		name: 'Shared Workflow',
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

function createManualCanaryWorkflow(id: string, canary: string): IWorkflowBase {
	return createBaseWorkflow({
		id,
		name: `Manual ${canary}`,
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
						assignments: [{ id: 'a1', name: 'canary', value: canary, type: 'string' }],
					},
				},
			},
		],
		connections: {
			'Manual Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
		},
	});
}

function createWebhookCanaryWorkflow(id: string, tenantTag: string): IWorkflowBase {
	return createBaseWorkflow({
		id,
		name: `Webhook ${tenantTag}`,
		nodes: [
			{
				id: 'w1',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				webhookId: id,
				position: [0, 0],
				parameters: { path: id, httpMethod: 'POST', responseMode: 'lastNode' },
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
							{ id: 'a1', name: 'tenantTag', value: tenantTag, type: 'string' },
							{ id: 'a2', name: 'echoed', value: '={{ $json.body.payload }}', type: 'string' },
						],
					},
				},
			},
		],
		connections: {
			Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
		},
	});
}

function createStaticDataWorkflow(id: string): IWorkflowBase {
	return createBaseWorkflow({
		id,
		name: 'Static Data Isolation Workflow',
		nodes: [
			{
				id: 's1',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				id: 's2',
				name: 'Code',
				type: 'n8n-nodes-base.code',
				typeVersion: 2,
				position: [220, 0],
				parameters: {
					jsCode:
						'const sd = $getWorkflowStaticData("global"); const prev = sd.secret || null; if ($json.secret) sd.secret = $json.secret; return [{ json: { prev, current: sd.secret || null } }];',
				},
			},
		],
		connections: {
			'Manual Trigger': { main: [[{ node: 'Code', type: 'main', index: 0 }]] },
		},
	});
}

function extractAllJsonFromRun(
	runData: Record<
		string,
		Array<{ data?: { main?: Array<Array<{ json: Record<string, unknown> }>> } }>
	>,
): Array<Record<string, unknown>> {
	return Object.values(runData).flatMap((tasks) =>
		tasks.flatMap(
			(task) => task.data?.main?.flatMap((branch) => branch?.map((item) => item.json) ?? []) ?? [],
		),
	);
}

interface TenantInstance {
	tenantId: string;
	engineConfig: EngineConfig;
	client: HpEngineClient;
	dispatcher: HpEngineDispatcher;
}

function createTenantInstance(
	baseUrl: string,
	adminToken: string,
	tenantId: string,
): TenantInstance {
	const engineConfig = new EngineConfig();
	engineConfig.hpEngineEnabled = true;
	engineConfig.hpEngineBaseUrl = baseUrl;
	engineConfig.hpEngineAdminToken = adminToken;
	engineConfig.hpEngineWfcBinaryPath = WFC_BIN;
	engineConfig.hpEngineTimeoutMs = 15_000;
	engineConfig.hpEngineTenantId = tenantId;

	const nodeTypes = mock<NodeTypes>();
	nodeTypes.exists.mockReturnValue(false);
	const logger = mock<Logger>();

	const compatibility = new HpEngineCompatibilityService(engineConfig, nodeTypes, logger);
	const client = new HpEngineClient(engineConfig);
	const dispatcher = new HpEngineDispatcher(engineConfig, compatibility, client, logger);

	return { tenantId, engineConfig, client, dispatcher };
}

describe.skipIf(!HAS_BINARIES)(
	'HP Engine multi-tenant isolation E2E (2 n8n instances -> 1 wfrt-rs)',
	() => {
		let wfrtProcess: ChildProcess;
		let port: number;
		let baseUrl: string;
		const adminToken = 'hp-mt-e2e-token-0123456789abcdef0123456789abcdef';

		let tenantAlpha: TenantInstance;
		let tenantBeta: TenantInstance;

		beforeAll(async () => {
			port = await getFreePort();
			baseUrl = `http://127.0.0.1:${port}`;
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

			tenantAlpha = createTenantInstance(baseUrl, adminToken, 'tenant-alpha');
			tenantBeta = createTenantInstance(baseUrl, adminToken, 'tenant-beta');

			await waitForReady(tenantAlpha.client);
		}, 15_000);

		afterAll(async () => {
			if (wfrtProcess && wfrtProcess.exitCode === null) {
				await new Promise<void>((resolve) => {
					wfrtProcess.once('exit', () => resolve());
					wfrtProcess.kill('SIGTERM');
				});
			}
		});

		it('isolates manual workflow deploys, executions, and read-back when both tenants use the same workflow ID', async () => {
			const sharedWorkflowId = 'wf-shared-manual';
			const alphaWorkflow = createManualCanaryWorkflow(sharedWorkflowId, 'ALPHA_MANUAL_CANARY');
			const betaWorkflow = createManualCanaryWorkflow(sharedWorkflowId, 'BETA_MANUAL_CANARY');

			// 1. Alpha deploys and runs shared workflow ID
			const alphaExec1 = await tenantAlpha.dispatcher.tryRouteAndRun({
				executionMode: 'manual',
				workflowData: alphaWorkflow,
				userId: 'user-alpha',
			});
			expect(alphaExec1).toBeDefined();
			expect(isExecutionIdHp(alphaExec1!)).toBe(true);
			const alphaRun1 = await tenantAlpha.dispatcher.waitForRun(
				alphaExec1 as ExecutionIdHp,
				'manual',
			);
			expect(alphaRun1?.status).toBe('success');
			expect(extractAllJsonFromRun(alphaRun1!.data.resultData.runData)).toContainEqual(
				expect.objectContaining({ canary: 'ALPHA_MANUAL_CANARY' }),
			);

			// 2. Beta deploys a different workflow with the exact same local workflow ID
			const betaExec1 = await tenantBeta.dispatcher.tryRouteAndRun({
				executionMode: 'manual',
				workflowData: betaWorkflow,
				userId: 'user-beta',
			});
			expect(betaExec1).toBeDefined();
			const betaRun1 = await tenantBeta.dispatcher.waitForRun(betaExec1 as ExecutionIdHp, 'manual');
			expect(betaRun1?.status).toBe('success');
			expect(extractAllJsonFromRun(betaRun1!.data.resultData.runData)).toContainEqual(
				expect.objectContaining({ canary: 'BETA_MANUAL_CANARY' }),
			);

			// 3. Re-running Alpha's workflow must still produce Alpha's canary (no deploy overwrite)
			const alphaExec2 = await tenantAlpha.dispatcher.tryRouteAndRun({
				executionMode: 'manual',
				workflowData: alphaWorkflow,
				userId: 'user-alpha',
			});
			const alphaRun2 = await tenantAlpha.dispatcher.waitForRun(
				alphaExec2 as ExecutionIdHp,
				'manual',
			);
			expect(alphaRun2?.status).toBe('success');
			const alpha2Json = extractAllJsonFromRun(alphaRun2!.data.resultData.runData);
			expect(alpha2Json).toContainEqual(expect.objectContaining({ canary: 'ALPHA_MANUAL_CANARY' }));
			expect(alpha2Json).not.toContainEqual(
				expect.objectContaining({ canary: 'BETA_MANUAL_CANARY' }),
			);

			// 4. Authorized own-tenant read-back unwraps local workflowId
			const alphaReadOwn = (await tenantAlpha.dispatcher.findOne(
				alphaExec1 as ExecutionIdHp,
				[sharedWorkflowId],
				{ includeData: true },
			)) as IExecutionResponse | undefined;
			expect(alphaReadOwn).toBeDefined();
			expect(alphaReadOwn?.workflowId).toBe(sharedWorkflowId);
			expect(extractAllJsonFromRun(alphaReadOwn!.data.resultData.runData)).toContainEqual(
				expect.objectContaining({ canary: 'ALPHA_MANUAL_CANARY' }),
			);

			// 5. Cross-tenant read-back via n8n dispatcher returns undefined even when local workflowId matches
			const betaReadAlphaFull = await tenantBeta.dispatcher.findOne(
				alphaExec1 as ExecutionIdHp,
				[sharedWorkflowId],
				{ includeData: true },
			);
			expect(betaReadAlphaFull).toBeUndefined();

			const betaReadAlphaMeta = await tenantBeta.dispatcher.findOne(
				alphaExec1 as ExecutionIdHp,
				[sharedWorkflowId],
				{ includeData: false },
			);
			expect(betaReadAlphaMeta).toBeUndefined();

			const betaWaitAlpha = await tenantBeta.dispatcher.waitForRun(
				alphaExec1 as ExecutionIdHp,
				'manual',
				200,
			);
			expect(betaWaitAlpha).toBeUndefined();

			const betaClientReadAlpha = await tenantBeta.client.getExecution(alphaExec1!);
			expect(betaClientReadAlpha).toBeNull();

			// 6. Cross-tenant cancel via n8n client is denied; own-tenant cancel succeeds
			expect(await tenantBeta.client.cancelExecution(alphaExec1!)).toBe(false);
			expect(await tenantAlpha.client.cancelExecution(alphaExec1!)).toBe(true);
		});

		it('isolates webhook workflows and payloads across tenants sharing the same local workflow ID', async () => {
			const sharedWebhookId = 'wf-shared-webhook';
			const alphaWebhook = createWebhookCanaryWorkflow(sharedWebhookId, 'TENANT_ALPHA_HOOK');
			const betaWebhook = createWebhookCanaryWorkflow(sharedWebhookId, 'TENANT_BETA_HOOK');

			const makeProcessData = (
				wf: IWorkflowBase,
				payload: string,
			): IWorkflowExecutionDataProcess => ({
				executionMode: 'webhook',
				workflowData: wf,
				executionData: createRunExecutionData({
					executionData: {
						nodeExecutionStack: [
							{
								node: wf.nodes[0],
								data: { main: [[{ json: { body: { payload } } }]] },
								source: null,
							},
						],
					},
				}),
			});

			const alphaExec = await tenantAlpha.dispatcher.tryRouteAndRun(
				makeProcessData(alphaWebhook, 'alpha-webhook-canary'),
			);
			const betaExec = await tenantBeta.dispatcher.tryRouteAndRun(
				makeProcessData(betaWebhook, 'beta-webhook-canary'),
			);

			const alphaRun = await tenantAlpha.dispatcher.waitForRun(
				alphaExec as ExecutionIdHp,
				'webhook',
			);
			const betaRun = await tenantBeta.dispatcher.waitForRun(betaExec as ExecutionIdHp, 'webhook');

			const alphaOut =
				alphaRun?.data.resultData.runData[alphaRun.data.resultData.lastNodeExecuted!]?.[0]?.data
					?.main?.[0]?.[0]?.json;
			const betaOut =
				betaRun?.data.resultData.runData[betaRun.data.resultData.lastNodeExecuted!]?.[0]?.data
					?.main?.[0]?.[0]?.json;

			expect(alphaOut).toEqual({ tenantTag: 'TENANT_ALPHA_HOOK', echoed: 'alpha-webhook-canary' });
			expect(betaOut).toEqual({ tenantTag: 'TENANT_BETA_HOOK', echoed: 'beta-webhook-canary' });

			// Remote workflow IDs are distinct so direct webhook paths do not collide
			const alphaRemoteId = tenantAlpha.client.toRemoteWorkflowId(sharedWebhookId);
			const betaRemoteId = tenantBeta.client.toRemoteWorkflowId(sharedWebhookId);
			expect(alphaRemoteId).not.toBe(betaRemoteId);

			const directAlpha = await fetch(`${baseUrl}/webhook/${encodeURIComponent(alphaRemoteId)}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-tenant-id': 'tenant-alpha' },
				body: JSON.stringify({ payload: 'direct-alpha' }),
			});
			expect(directAlpha.status).toBe(200);
			expect(await directAlpha.text()).toContain('TENANT_ALPHA_HOOK');

			const directBeta = await fetch(`${baseUrl}/webhook/${encodeURIComponent(betaRemoteId)}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-tenant-id': 'tenant-beta' },
				body: JSON.stringify({ payload: 'direct-beta' }),
			});
			expect(directBeta.status).toBe(200);
			expect(await directBeta.text()).toContain('TENANT_BETA_HOOK');
		});

		it('isolates static data workflow runs and enforces wfrt-rs cross-tenant execution boundaries without existence oracles', async () => {
			const staticWfId = 'wf-shared-static';
			const staticWf = createStaticDataWorkflow(staticWfId);

			const alphaExec = await tenantAlpha.dispatcher.tryRouteAndRun({
				executionMode: 'manual',
				workflowData: staticWf,
				userId: 'user-alpha',
				executionData: createRunExecutionData({
					executionData: {
						nodeExecutionStack: [
							{
								node: staticWf.nodes[0],
								data: { main: [[{ json: { secret: 'ALPHA_STATIC_CANARY' } }]] },
								source: null,
							},
						],
					},
				}),
			});
			const alphaRun = await tenantAlpha.dispatcher.waitForRun(
				alphaExec as ExecutionIdHp,
				'manual',
			);
			expect(alphaRun?.status).toBe('success');
			expect(extractAllJsonFromRun(alphaRun!.data.resultData.runData)).toContainEqual(
				expect.objectContaining({ current: 'ALPHA_STATIC_CANARY' }),
			);

			const betaExec = await tenantBeta.dispatcher.tryRouteAndRun({
				executionMode: 'manual',
				workflowData: staticWf,
				userId: 'user-beta',
			});
			const betaRun = await tenantBeta.dispatcher.waitForRun(betaExec as ExecutionIdHp, 'manual');
			expect(betaRun?.status).toBe('success');
			const betaJson = extractAllJsonFromRun(betaRun!.data.resultData.runData);
			expect(betaJson).not.toContainEqual(expect.objectContaining({ prev: 'ALPHA_STATIC_CANARY' }));
			expect(betaJson).not.toContainEqual(
				expect.objectContaining({ current: 'ALPHA_STATIC_CANARY' }),
			);

			// Direct wfrt-rs HTTP enforcement checks using tenant-beta header against tenant-alpha execution
			const betaHeaders = {
				authorization: `Bearer ${adminToken}`,
				'x-tenant-id': 'tenant-beta',
			};

			const [
				getRes,
				listRes,
				listQueryRes,
				logsRes,
				waitRes,
				metaRes,
				annotRes,
				retryRes,
				spoofBodyRes,
				cancelRes,
				collisionRes,
			] = await Promise.all([
				fetch(`${baseUrl}/_admin/executions/${alphaExec}`, { headers: betaHeaders }),
				fetch(`${baseUrl}/_admin/executions`, { headers: betaHeaders }),
				fetch(`${baseUrl}/_admin/executions?tenant=tenant-alpha`, { headers: betaHeaders }),
				fetch(`${baseUrl}/_admin/executions/${alphaExec}/logs`, { headers: betaHeaders }),
				fetch(`${baseUrl}/_admin/executions/${alphaExec}/wait?timeout_ms=100`, {
					headers: betaHeaders,
				}),
				fetch(`${baseUrl}/_admin/executions/${alphaExec}/metadata`, {
					method: 'PUT',
					headers: { ...betaHeaders, 'content-type': 'application/json' },
					body: JSON.stringify({ key: 'cross-tenant' }),
				}),
				fetch(`${baseUrl}/_admin/executions/${alphaExec}/annotations`, {
					method: 'PUT',
					headers: { ...betaHeaders, 'content-type': 'application/json' },
					body: JSON.stringify(['cross-tenant']),
				}),
				fetch(`${baseUrl}/_admin/executions/${alphaExec}/retry`, {
					method: 'POST',
					headers: { ...betaHeaders, 'content-type': 'application/json' },
					body: '{}',
				}),
				fetch(`${baseUrl}/_admin/executions`, {
					method: 'POST',
					headers: { ...betaHeaders, 'content-type': 'application/json' },
					body: JSON.stringify({
						workflow_id: tenantBeta.client.toRemoteWorkflowId(staticWfId),
						tenant_id: 'tenant-alpha',
						mode: 'manual',
					}),
				}),
				fetch(`${baseUrl}/_admin/cancel/${alphaExec}`, {
					method: 'POST',
					headers: betaHeaders,
				}),
				fetch(`${baseUrl}/_admin/executions`, {
					method: 'POST',
					headers: { ...betaHeaders, 'content-type': 'application/json' },
					body: JSON.stringify({
						workflow_id: tenantBeta.client.toRemoteWorkflowId(staticWfId),
						execution_id: alphaExec,
						mode: 'manual',
					}),
				}),
			]);

			// Cross-tenant execution lookups & mutations return 404 (no 403/409 existence oracle)
			expect(getRes.status).toBe(404);
			expect(listRes.status).toBe(200);
			const listBody = (await listRes.json()) as { executions: Array<{ execution_id: string }> };
			expect(listBody.executions.some((e) => e.execution_id === alphaExec)).toBe(false);
			expect(listQueryRes.status).toBe(403);
			expect(logsRes.status).toBe(404);
			expect(waitRes.status).toBe(404);
			expect(metaRes.status).toBe(404);
			expect(annotRes.status).toBe(404);
			expect(retryRes.status).toBe(404);
			expect(spoofBodyRes.status).toBe(403);

			// Cross-tenant POST /_admin/cancel/:run_id returns 404 and does not cancel tenant-alpha's run
			expect(cancelRes.status).toBe(404);
			const alphaAfterCancel = await tenantAlpha.client.getExecution(alphaExec!);
			expect(alphaAfterCancel?.status).toBe('success');

			// Cross-tenant execution_id reuse does not leak a 409 existence oracle or overwrite tenant-alpha's record
			expect(collisionRes.status).not.toBe(409);
			expect(collisionRes.status).not.toBe(403);
			const alphaAfterCollision = await tenantAlpha.client.getExecution(alphaExec!);
			expect(alphaAfterCollision?.tenantId).toBe('tenant-alpha');
			expect(alphaAfterCollision?.status).toBe('success');

			// Duplicate X-Tenant-Id headers are rejected with 400
			const dupHeaderRes = await rawHttpRequest(port, 'GET', `/_admin/executions/${alphaExec}`, [
				['Authorization', `Bearer ${adminToken}`],
				['X-Tenant-Id', 'tenant-alpha'],
				['X-Tenant-Id', 'tenant-beta'],
			]);
			expect(dupHeaderRes.status).toBe(400);
		});

		it('isolates identical raw workflow IDs and webhooks server-side in wfrt-rs without n8n-side ID hashing', async () => {
			const rawClient = createTenantInstance(baseUrl, adminToken, '').client;
			const rawManualId = 'raw-unhashed-manual';
			const rawWebhookId = 'raw-unhashed-webhook';

			const manualA = await rawClient.compileWorkflow(
				createManualCanaryWorkflow(rawManualId, 'SERVER_RAW_TENANT_A'),
			);
			const manualB = await rawClient.compileWorkflow(
				createManualCanaryWorkflow(rawManualId, 'SERVER_RAW_TENANT_B'),
			);
			const hookA = await rawClient.compileWorkflow(
				createWebhookCanaryWorkflow(rawWebhookId, 'SERVER_RAW_HOOK_A'),
			);
			const hookB = await rawClient.compileWorkflow(
				createWebhookCanaryWorkflow(rawWebhookId, 'SERVER_RAW_HOOK_B'),
			);

			const headersFor = (tenant: string, contentType?: string): Record<string, string> => ({
				authorization: `Bearer ${adminToken}`,
				'x-tenant-id': tenant,
				...(contentType ? { 'content-type': contentType } : {}),
			});

			// Deploy & activate exact same raw manual workflowId under tenant-a and tenant-b
			for (const [tenant, wfbc] of [
				['tenant-a', manualA.wfbc],
				['tenant-b', manualB.wfbc],
			] as const) {
				const dep = await fetch(`${baseUrl}/_admin/deploy/${rawManualId}`, {
					method: 'POST',
					headers: headersFor(tenant, 'application/octet-stream'),
					body: new Uint8Array(wfbc),
				});
				expect(dep.status).toBe(200);
				const act = await fetch(`${baseUrl}/_admin/workflows/${rawManualId}`, {
					method: 'PATCH',
					headers: headersFor(tenant, 'application/json'),
					body: JSON.stringify({ active: true }),
				});
				expect(act.status).toBe(200);
			}

			// Execute exact same raw manual workflowId under tenant-a and tenant-b
			const runRawManual = async (
				tenant: string,
			): Promise<{ execId: string; bodyText: string }> => {
				const start = await fetch(`${baseUrl}/_admin/executions`, {
					method: 'POST',
					headers: headersFor(tenant, 'application/json'),
					body: JSON.stringify({ workflow_id: rawManualId, mode: 'manual' }),
				});
				expect(start.status).toBe(200);
				const started = (await start.json()) as { execution_id: string };
				const wait = await fetch(
					`${baseUrl}/_admin/executions/${started.execution_id}/wait?timeout_ms=5000`,
					{ headers: headersFor(tenant) },
				);
				expect(wait.status).toBe(200);
				const get = await fetch(`${baseUrl}/_admin/executions/${started.execution_id}`, {
					headers: headersFor(tenant),
				});
				expect(get.status).toBe(200);
				return { execId: started.execution_id, bodyText: await get.text() };
			};

			const resA = await runRawManual('tenant-a');
			const resB = await runRawManual('tenant-b');
			expect(resA.bodyText).toContain('SERVER_RAW_TENANT_A');
			expect(resA.bodyText).not.toContain('SERVER_RAW_TENANT_B');
			expect(resB.bodyText).toContain('SERVER_RAW_TENANT_B');
			expect(resB.bodyText).not.toContain('SERVER_RAW_TENANT_A');

			// Deploy & activate exact same raw webhook workflowId under tenant-a and tenant-b
			for (const [tenant, wfbc] of [
				['tenant-a', hookA.wfbc],
				['tenant-b', hookB.wfbc],
			] as const) {
				const dep = await fetch(`${baseUrl}/_admin/deploy/${rawWebhookId}`, {
					method: 'POST',
					headers: headersFor(tenant, 'application/octet-stream'),
					body: new Uint8Array(wfbc),
				});
				expect(dep.status).toBe(200);
				const act = await fetch(`${baseUrl}/_admin/workflows/${rawWebhookId}`, {
					method: 'PATCH',
					headers: headersFor(tenant, 'application/json'),
					body: JSON.stringify({ active: true }),
				});
				expect(act.status).toBe(200);
			}

			// Invoke exact same raw webhook path under tenant-a vs tenant-b
			const directHookA = await fetch(`${baseUrl}/webhook/${rawWebhookId}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-tenant-id': 'tenant-a' },
				body: JSON.stringify({ payload: 'from-a' }),
			});
			expect(directHookA.status).toBe(200);
			const hookABody = await directHookA.text();
			expect(hookABody).toContain('SERVER_RAW_HOOK_A');
			expect(hookABody).not.toContain('SERVER_RAW_HOOK_B');

			const directHookB = await fetch(`${baseUrl}/webhook/${rawWebhookId}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-tenant-id': 'tenant-b' },
				body: JSON.stringify({ payload: 'from-b' }),
			});
			expect(directHookB.status).toBe(200);
			const hookBBody = await directHookB.text();
			expect(hookBBody).toContain('SERVER_RAW_HOOK_B');
			expect(hookBBody).not.toContain('SERVER_RAW_HOOK_A');

			// Empty/whitespace X-Tenant-Id returns 400 on /_admin/executions* and /_admin/metering
			for (const badHeader of ['', '   ', '\t']) {
				const listBad = await rawHttpRequest(port, 'GET', '/_admin/executions', [
					['Authorization', `Bearer ${adminToken}`],
					['X-Tenant-Id', badHeader],
				]);
				expect(listBad.status).toBe(400);

				const getBad = await rawHttpRequest(port, 'GET', `/_admin/executions/${resA.execId}`, [
					['Authorization', `Bearer ${adminToken}`],
					['X-Tenant-Id', badHeader],
				]);
				expect(getBad.status).toBe(400);

				const meteringBad = await rawHttpRequest(port, 'GET', '/_admin/metering', [
					['Authorization', `Bearer ${adminToken}`],
					['X-Tenant-Id', badHeader],
				]);
				expect(meteringBad.status).toBe(400);
			}

			// Omitted X-Tenant-Id is scoped to "default" and never leaks tenant-a or tenant-b
			const defaultHeaders = { authorization: `Bearer ${adminToken}` };
			const defaultListRes = await fetch(`${baseUrl}/_admin/executions`, {
				headers: defaultHeaders,
			});
			expect(defaultListRes.status).toBe(200);
			const defaultList = (await defaultListRes.json()) as {
				executions: Array<{ execution_id: string; tenant_id?: string }>;
			};
			expect(defaultList.executions.some((e) => e.execution_id === resA.execId)).toBe(false);
			expect(defaultList.executions.some((e) => e.execution_id === resB.execId)).toBe(false);
			for (const exec of defaultList.executions) {
				if (exec.tenant_id !== undefined) {
					expect(exec.tenant_id).toBe('default');
				}
			}

			const defaultGetA = await fetch(`${baseUrl}/_admin/executions/${resA.execId}`, {
				headers: defaultHeaders,
			});
			expect(defaultGetA.status).toBe(404);

			const defaultMeteringRes = await fetch(`${baseUrl}/_admin/metering`, {
				headers: defaultHeaders,
			});
			expect(defaultMeteringRes.status).toBe(200);
			const defaultMeteringText = await defaultMeteringRes.text();
			expect(defaultMeteringText).not.toContain('tenant-a');
			expect(defaultMeteringText).not.toContain('tenant-b');
		});

		it('rejects malformed N8N_HP_ENGINE_TENANT_ID values before sending requests', async () => {
			const invalidValues = [
				'   ',
				'-leading-dash',
				'tenant alpha',
				'alpha\r\nX-Other: 1',
				'../alpha',
			];
			for (const invalid of invalidValues) {
				const badInstance = createTenantInstance(baseUrl, adminToken, invalid);
				await expect(
					badInstance.client.getExecution('hp-01960000-0000-7000-8000-000000000001'),
				).rejects.toThrow(HpEngineRequestError);
			}
		});
	},
);
