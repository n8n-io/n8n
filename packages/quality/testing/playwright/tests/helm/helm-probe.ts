import type { ClusterInfoResponse } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import { request, test, type APIRequestContext, type APIResponse } from '@playwright/test';
import flatted from 'flatted';
import {
	createHelmStack,
	evaluatePodReplacement,
	parsePodStatuses,
	pollHealthEndpoint,
	S3Client,
	type HelmMainPodEndpoint,
	type HelmPodStatus,
	type HelmProfileName,
	type HelmS3Config,
	type HelmStack,
	type HelmStackInfo,
} from 'n8n-containers';
import { nanoid } from 'nanoid';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

import { INSTANCE_OWNER_CREDENTIALS } from '../../config/test-users';

const execFileAsync = promisify(execFile);

export interface HelmRequestOptions {
	method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
	headers?: Record<string, string>;
	data?: unknown;
	timeout?: number;
}

export interface HelmWebhookWorkflow {
	workflowId: string;
	webhookPath: string;
}

export interface HelmWebhookResponse {
	status: number;
	ok: boolean;
	body: unknown;
	text: string;
}

export interface HelmExecutionSummary {
	executionId: string;
	status: string;
	finished: boolean;
	runData: Record<string, unknown>;
}

export interface HelmWorkflowSnapshot {
	id: string;
	name: string;
	active: boolean;
}

export interface HelmCredentialSnapshot {
	id: string;
	name: string;
	type: string;
	data: Record<string, unknown>;
}

export interface HelmExecutionDetail extends HelmExecutionSummary {
	workflowId: string;
}

export interface HelmPodSummary {
	name: string;
	uid: string;
	containers: Record<string, string>;
}

export interface HelmPodReplacementResult {
	deletedPod: HelmPodSummary;
	replacementPod: HelmPodSummary;
	/** Elapsed ms from delete request until Kubernetes created a replacement pod. */
	replacementCreatedMs: number;
	/** Elapsed ms from delete request until the replacement pod reached Running + Ready. */
	podReadyMs: number;
	/** Elapsed ms from delete request until the deleted pod exited the cluster. */
	oldPodTerminatedMs: number;
	/**
	 * Elapsed ms from delete request until full recovery: replacement pod Ready,
	 * deleted pod terminated, and optional HTTP readiness endpoint returning 200.
	 */
	readinessDurationMs: number;
}

export interface HelmBinaryRoundTripWorkflow {
	workflowId: string;
	webhookPath: string;
	payload: string;
	expectedExtracted: string;
}

export interface HelmProfileContext {
	info: HelmStackInfo;
	probe: HelmProbe;
	version: string;
}

function normalizeBaseUrl(baseUrl: string): string {
	return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

function normalizeRelativePath(relativePath: string): string {
	return relativePath.replace(/^\/+/, '');
}

function unwrapData(body: unknown): Record<string, unknown> {
	if (!isRecord(body)) return {};
	if (isRecord(body.data)) return body.data;
	return body;
}

function toIdString(value: unknown): string {
	if (typeof value === 'string') return value;
	if (typeof value === 'number') return String(value);
	return '';
}

const PRE_CONNECT_ERROR_PATTERN =
	/\b(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ENOTFOUND)\b/i;
const IDEMPOTENT_TRANSIENT_ERROR_PATTERN = /\b(ECONNRESET|EPIPE)\b|socket hang up/i;

function formatErrorText(error: unknown, depth = 0): string {
	if (!(error instanceof Error)) return String(error);
	const code = 'code' in error && typeof error.code === 'string' ? ` ${error.code}` : '';
	const cause =
		depth < 2 && error.cause !== undefined ? ` ${formatErrorText(error.cause, depth + 1)}` : '';
	return `${error.message}${code}${cause}`;
}

function isRetryableWebhookError(error: unknown, method: string): boolean {
	const text = formatErrorText(error);
	if (PRE_CONNECT_ERROR_PATTERN.test(text)) {
		return true;
	}
	if (method === 'GET' || method === 'HEAD') {
		return IDEMPOTENT_TRANSIENT_ERROR_PATTERN.test(text);
	}
	return false;
}

async function parseJsonBody(response: APIResponse): Promise<{ body: unknown; text: string }> {
	const text = await response.text();
	try {
		return { body: JSON.parse(text), text };
	} catch {
		return { body: null, text };
	}
}

/**
 * API-only probe for n8n running inside K3s via Helm (no browser, no e2e controller).
 */
export class HelmProbe {
	readonly baseUrl: string;
	private readonly cookies = new Map<string, string>();
	private readonly extraContexts = new Map<string, APIRequestContext>();

	private constructor(
		baseUrl: string,
		private readonly context: APIRequestContext,
	) {
		this.baseUrl = baseUrl;
	}

	static async create(baseUrl: string): Promise<HelmProbe> {
		const normalized = normalizeBaseUrl(baseUrl);
		const context = await request.newContext({
			baseURL: normalized,
			ignoreHTTPSErrors: true,
		});
		return new HelmProbe(normalized, context);
	}

	async dispose(): Promise<void> {
		const contexts = [this.context, ...this.extraContexts.values()];
		this.extraContexts.clear();
		const results = await Promise.allSettled(contexts.map(async (ctx) => await ctx.dispose()));
		const firstRejected = results.find(
			(result): result is PromiseRejectedResult => result.status === 'rejected',
		);
		if (firstRejected) {
			throw firstRejected.reason instanceof Error
				? firstRejected.reason
				: new Error(String(firstRejected.reason));
		}
	}

	private async contextForUrl(targetBaseUrl: string): Promise<APIRequestContext> {
		const normalized = normalizeBaseUrl(targetBaseUrl);
		if (normalized === this.baseUrl) {
			return this.context;
		}
		const existing = this.extraContexts.get(normalized);
		if (existing) {
			return existing;
		}
		const created = await request.newContext({
			baseURL: normalized,
			ignoreHTTPSErrors: true,
		});
		this.extraContexts.set(normalized, created);
		return created;
	}

	private captureCookies(response: APIResponse): void {
		for (const header of response.headersArray()) {
			if (header.name.toLowerCase() !== 'set-cookie') continue;
			const pair = header.value.split(';', 1)[0]?.trim();
			if (!pair) continue;
			const separator = pair.indexOf('=');
			if (separator <= 0) continue;
			const name = pair.slice(0, separator).trim();
			const value = pair.slice(separator + 1).trim();
			if (value.length === 0) {
				this.cookies.delete(name);
			} else {
				this.cookies.set(name, value);
			}
		}
	}

	private cookieHeader(): string | undefined {
		if (this.cookies.size === 0) return undefined;
		return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
	}

	async send(relativePath: string, options: HelmRequestOptions = {}): Promise<APIResponse> {
		const method = options.method ?? 'GET';
		const headers: Record<string, string> = {
			'browser-id': 'helm-probe',
			...options.headers,
		};
		const cookie = this.cookieHeader();
		const hasCookieHeader = Object.keys(headers).some((key) => key.toLowerCase() === 'cookie');
		if (cookie && !hasCookieHeader) {
			headers.cookie = cookie;
		}

		const maxRetries = method === 'GET' || method === 'HEAD' ? 3 : 0;
		const response = await this.context.fetch(normalizeRelativePath(relativePath), {
			method,
			headers,
			data: options.data,
			timeout: options.timeout,
			maxRetries,
		});
		this.captureCookies(response);
		return response;
	}

	async signIn(options: { expectExistingOwner?: boolean } = {}): Promise<{ version: string }> {
		const readinessDeadline = Date.now() + 30_000;
		let ready = false;
		let lastStatus = 0;
		let lastBody = '';

		while (Date.now() < readinessDeadline) {
			try {
				const res = await this.send('healthz/readiness');
				lastStatus = res.status();
				lastBody = await res.text();
				if (res.ok()) {
					ready = true;
					break;
				}
			} catch (error) {
				lastStatus = 0;
				lastBody = error instanceof Error ? error.message : String(error);
			}
			await sleep(250);
		}
		if (!ready) {
			throw new Error(`Readiness check failed (${lastStatus}): ${lastBody.slice(0, 300)}`);
		}

		const settingsRes = await this.send('rest/settings');
		const settingsParsed = await parseJsonBody(settingsRes);
		if (!settingsRes.ok()) {
			throw new Error(
				`GET rest/settings failed (${settingsRes.status()}): ${settingsParsed.text.slice(0, 300)}`,
			);
		}
		const settingsData = unwrapData(settingsParsed.body);
		const userManagement = isRecord(settingsData.userManagement) ? settingsData.userManagement : {};
		const needsOwnerSetup = userManagement.showSetupOnFirstLoad !== false;

		if (needsOwnerSetup) {
			if (options.expectExistingOwner) {
				throw new Error(
					'Expected existing owner account to persist across upgrade, but n8n requested initial owner setup',
				);
			}
			const setupRes = await this.send('rest/owner/setup', {
				method: 'POST',
				data: {
					email: INSTANCE_OWNER_CREDENTIALS.email,
					firstName: INSTANCE_OWNER_CREDENTIALS.firstName,
					lastName: INSTANCE_OWNER_CREDENTIALS.lastName,
					password: INSTANCE_OWNER_CREDENTIALS.password,
				},
			});
			if (!setupRes.ok()) {
				const text = await setupRes.text();
				throw new Error(
					`POST rest/owner/setup failed (${setupRes.status()}): ${text.slice(0, 300)}`,
				);
			}
		}

		this.cookies.clear();
		const loginRes = await this.send('rest/login', {
			method: 'POST',
			data: {
				emailOrLdapLoginId: INSTANCE_OWNER_CREDENTIALS.email,
				password: INSTANCE_OWNER_CREDENTIALS.password,
			},
		});
		const loginParsed = await parseJsonBody(loginRes);
		if (!loginRes.ok()) {
			throw new Error(
				`POST rest/login failed (${loginRes.status()}): ${loginParsed.text.slice(0, 300)}`,
			);
		}
		const loginData = unwrapData(loginParsed.body);
		if (typeof loginData.id !== 'string' || loginData.id.length === 0) {
			throw new Error(`POST rest/login returned no user id: ${loginParsed.text.slice(0, 300)}`);
		}

		const authSettingsRes = await this.send('rest/settings');
		const authSettingsParsed = await parseJsonBody(authSettingsRes);
		const authSettingsData = authSettingsRes.ok()
			? unwrapData(authSettingsParsed.body)
			: settingsData;
		const version =
			typeof authSettingsData.versionCli === 'string' && authSettingsData.versionCli.length > 0
				? authSettingsData.versionCli
				: 'unknown';

		return { version };
	}

	async createWorkflow(
		workflow: Record<string, unknown>,
	): Promise<{ id: string; versionId: string }> {
		const response = await this.send('rest/workflows', {
			method: 'POST',
			data: workflow,
		});
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(`POST rest/workflows failed (${response.status()}): ${text.slice(0, 400)}`);
		}
		const data = unwrapData(body);
		const id = toIdString(data.id);
		const versionId = typeof data.versionId === 'string' ? data.versionId : '';
		if (!id) {
			throw new Error(`POST rest/workflows returned no workflow id: ${text.slice(0, 400)}`);
		}
		return { id, versionId };
	}

	async activateWorkflow(workflowId: string, versionId: string): Promise<void> {
		let response = await this.send(`rest/workflows/${workflowId}/activate`, {
			method: 'POST',
			data: { versionId },
		});
		if (response.status() === 404 || response.status() === 405) {
			response = await this.send(`rest/workflows/${workflowId}`, {
				method: 'PATCH',
				data: { active: true, versionId },
			});
		}
		if (!response.ok()) {
			const text = await response.text();
			throw new Error(
				`Activate workflow ${workflowId} failed (${response.status()}): ${text.slice(0, 400)}`,
			);
		}
	}

	async readWorkflow(workflowId: string): Promise<HelmWorkflowSnapshot> {
		const response = await this.send(`rest/workflows/${workflowId}`);
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(
				`GET rest/workflows/${workflowId} failed (${response.status()}): ${text.slice(0, 400)}`,
			);
		}
		const data = unwrapData(body);
		return {
			id: toIdString(data.id),
			name: typeof data.name === 'string' ? data.name : '',
			active: data.active === true,
		};
	}

	async createCredential(credential: {
		name: string;
		type: string;
		data: Record<string, unknown>;
	}): Promise<{ id: string; name: string }> {
		const response = await this.send('rest/credentials', {
			method: 'POST',
			data: credential,
		});
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(`POST rest/credentials failed (${response.status()}): ${text.slice(0, 400)}`);
		}
		const data = unwrapData(body);
		const id = toIdString(data.id);
		if (!id) {
			throw new Error(`POST rest/credentials returned no credential id: ${text.slice(0, 400)}`);
		}
		return { id, name: credential.name };
	}

	async readCredentialWithData(credentialId: string): Promise<HelmCredentialSnapshot> {
		const response = await this.send(`rest/credentials/${credentialId}?includeData=true`);
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(
				`GET rest/credentials/${credentialId}?includeData=true failed (${response.status()}): ${text.slice(0, 400)}`,
			);
		}
		const data = unwrapData(body);
		return {
			id: toIdString(data.id),
			name: typeof data.name === 'string' ? data.name : '',
			type: typeof data.type === 'string' ? data.type : '',
			data: isRecord(data.data) ? data.data : {},
		};
	}

	async readExecutionById(executionId: string): Promise<HelmExecutionDetail> {
		const response = await this.send(`rest/executions/${executionId}`);
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(
				`GET rest/executions/${executionId} failed (${response.status()}): ${text.slice(0, 400)}`,
			);
		}
		const detail = unwrapData(body);
		const parsedData: unknown =
			typeof detail.data === 'string' ? flatted.parse(detail.data) : detail.data;
		const resultData =
			isRecord(parsedData) && isRecord(parsedData.resultData) ? parsedData.resultData : null;
		const runData = resultData && isRecord(resultData.runData) ? resultData.runData : {};
		return {
			executionId: toIdString(detail.id),
			workflowId: toIdString(detail.workflowId),
			status: typeof detail.status === 'string' ? detail.status : '',
			finished: detail.finished === true,
			runData,
		};
	}

	async createEchoWebhookWorkflow(
		methodOrOptions:
			| 'GET'
			| 'POST'
			| { method?: 'GET' | 'POST'; headerAuthCredential?: { id: string; name: string } } = 'GET',
	): Promise<HelmWebhookWorkflow> {
		const options =
			typeof methodOrOptions === 'string' ? { method: methodOrOptions } : methodOrOptions;
		const method = options.method ?? 'GET';
		const headerAuthCredential = options.headerAuthCredential;
		const suffix = nanoid(8).toLowerCase();
		const webhookPath = `helm-webhook-${suffix}`;
		const webhookParameters: Record<string, unknown> = {
			httpMethod: method,
			path: webhookPath,
			responseMode: 'lastNode',
			responseData: 'firstEntryJson',
			options: {},
		};
		if (headerAuthCredential) {
			webhookParameters.authentication = 'headerAuth';
		}

		const webhookNode: Record<string, unknown> = {
			id: 'webhook',
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2,
			position: [0, 0],
			webhookId: nanoid(12),
			parameters: webhookParameters,
		};
		if (headerAuthCredential) {
			webhookNode.credentials = {
				httpHeaderAuth: {
					id: headerAuthCredential.id,
					name: headerAuthCredential.name,
				},
			};
		}

		const { id: workflowId, versionId } = await this.createWorkflow({
			name: `Helm Probe Webhook (${suffix})`,
			active: false,
			nodes: [
				webhookNode,
				{
					id: 'set',
					name: 'Edit Fields',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [220, 0],
					parameters: {
						assignments: {
							assignments: [
								{
									id: 'echo',
									name: 'echo',
									value: "={{ 'helm:' + $json.query.token }}",
									type: 'string',
								},
							],
						},
						options: {},
					},
				},
			],
			connections: {
				Webhook: { main: [[{ node: 'Edit Fields', type: 'main', index: 0 }]] },
			},
			settings: { executionOrder: 'v1' },
		});

		await this.activateWorkflow(workflowId, versionId);
		return { workflowId, webhookPath };
	}

	async createBinaryRoundTripWorkflow(): Promise<HelmBinaryRoundTripWorkflow> {
		const token = nanoid(10);
		const payload = `helm-s3-binary-${token}`;
		const expectedExtracted = `${payload}:written`;
		const webhookPath = `helm-binary-${nanoid(8).toLowerCase()}`;

		const { id: workflowId, versionId } = await this.createWorkflow({
			name: `Helm Probe Binary (${token})`,
			active: false,
			nodes: [
				{
					id: 'webhook',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					position: [0, 0],
					webhookId: nanoid(12),
					parameters: {
						httpMethod: 'POST',
						path: webhookPath,
						responseMode: 'lastNode',
						responseData: 'firstEntryJson',
						options: { binaryData: true },
					},
				},
				{
					id: 'extract-upload',
					name: 'Extract Uploaded',
					type: 'n8n-nodes-base.extractFromFile',
					typeVersion: 1.1,
					position: [220, 0],
					parameters: {
						operation: 'text',
						binaryPropertyName: 'data',
						destinationKey: 'uploaded',
						options: {},
					},
				},
				{
					id: 'set',
					name: 'Transform',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [440, 0],
					parameters: {
						assignments: {
							assignments: [
								{
									id: 'text',
									name: 'text',
									value: "={{ $json.uploaded + ':written' }}",
									type: 'string',
								},
							],
						},
						options: {},
					},
				},
				{
					id: 'convert',
					name: 'Convert to File',
					type: 'n8n-nodes-base.convertToFile',
					typeVersion: 1.1,
					position: [660, 0],
					parameters: {
						operation: 'toText',
						sourceProperty: 'text',
						binaryPropertyName: 'written',
						options: { fileName: 'probe.txt' },
					},
				},
				{
					id: 'extract-written',
					name: 'Extract Written',
					type: 'n8n-nodes-base.extractFromFile',
					typeVersion: 1.1,
					position: [880, 0],
					parameters: {
						operation: 'text',
						binaryPropertyName: 'written',
						destinationKey: 'extracted',
						options: {},
					},
				},
			],
			connections: {
				Webhook: { main: [[{ node: 'Extract Uploaded', type: 'main', index: 0 }]] },
				'Extract Uploaded': { main: [[{ node: 'Transform', type: 'main', index: 0 }]] },
				Transform: { main: [[{ node: 'Convert to File', type: 'main', index: 0 }]] },
				'Convert to File': { main: [[{ node: 'Extract Written', type: 'main', index: 0 }]] },
			},
			settings: { executionOrder: 'v1' },
		});

		await this.activateWorkflow(workflowId, versionId);
		return { workflowId, webhookPath, payload, expectedExtracted };
	}

	async triggerWebhookAt(
		targetBaseUrl: string,
		webhookPath: string,
		options: HelmRequestOptions & {
			query?: Record<string, string>;
			retryNotFound?: boolean;
			maxNotFoundRetries?: number;
			retryDelayMs?: number;
			retryTimeoutMs?: number;
		} = {},
	): Promise<HelmWebhookResponse> {
		const ctx = await this.contextForUrl(targetBaseUrl);
		const method = options.method ?? 'GET';
		const retryNotFound = options.retryNotFound ?? true;
		const maxNotFoundRetries = retryNotFound ? (options.maxNotFoundRetries ?? 20) : 0;
		const retryDelayMs = options.retryDelayMs ?? 250;
		const retryDeadline = Date.now() + (options.retryTimeoutMs ?? 30_000);
		const queryString = options.query ? `?${new URLSearchParams(options.query).toString()}` : '';
		const targetPath = `webhook/${normalizeRelativePath(webhookPath)}${queryString}`;

		for (let attempt = 0; attempt <= maxNotFoundRetries; attempt++) {
			let response: APIResponse;
			try {
				response = await ctx.fetch(targetPath, {
					method,
					headers: options.headers,
					data: options.data,
					timeout: options.timeout,
				});
			} catch (error) {
				const remainingMs = retryDeadline - Date.now();
				if (
					attempt === maxNotFoundRetries ||
					remainingMs <= 0 ||
					!isRetryableWebhookError(error, method)
				) {
					throw error;
				}
				await sleep(Math.min(retryDelayMs, remainingMs));
				continue;
			}

			const remainingMs = retryDeadline - Date.now();
			if (response.status() !== 404 || attempt === maxNotFoundRetries || remainingMs <= 0) {
				const parsed = await parseJsonBody(response);
				return {
					status: response.status(),
					ok: response.ok(),
					body: parsed.body,
					text: parsed.text,
				};
			}
			await sleep(Math.min(retryDelayMs, remainingMs));
		}

		throw new Error(`No response received from ${targetBaseUrl}/${targetPath}`);
	}

	async readExecutions(
		workflowId: string,
		expectedCount = 1,
		timeoutMs = 30_000,
	): Promise<HelmExecutionSummary[]> {
		const deadline = Date.now() + timeoutMs;
		const params = new URLSearchParams({
			filter: JSON.stringify({ workflowId }),
			limit: String(Math.max(5, expectedCount + 2)),
		});

		let settledIds: string[] = [];
		let lastCompletedCount = 0;
		while (Date.now() < deadline) {
			const listRes = await this.send(`rest/executions?${params.toString()}`);
			const { body, text } = await parseJsonBody(listRes);
			if (!listRes.ok()) {
				throw new Error(`GET rest/executions failed (${listRes.status()}): ${text.slice(0, 400)}`);
			}
			const listData = unwrapData(body);
			const results = Array.isArray(listData.results)
				? listData.results
				: Array.isArray(body)
					? body
					: [];

			const completed: Array<{ id: string; status: string }> = [];
			for (const entry of results) {
				if (!isRecord(entry)) continue;
				const status = typeof entry.status === 'string' ? entry.status : '';
				if (
					status === 'success' ||
					status === 'error' ||
					status === 'crashed' ||
					status === 'canceled'
				) {
					const id = toIdString(entry.id);
					if (id) completed.push({ id, status });
				}
			}

			const failed = completed.find((entry) => entry.status !== 'success');
			if (failed) {
				throw new Error(
					`Execution ${failed.id} for workflow ${workflowId} finished with status "${failed.status}"`,
				);
			}

			lastCompletedCount = completed.length;
			if (completed.length >= expectedCount) {
				settledIds = completed.slice(0, expectedCount).map((entry) => entry.id);
				break;
			}
			await sleep(250);
		}

		if (settledIds.length < expectedCount) {
			throw new Error(
				`Expected ${expectedCount} finished execution(s) for workflow ${workflowId} within ${timeoutMs}ms, found ${lastCompletedCount}`,
			);
		}

		const summaries: HelmExecutionSummary[] = [];
		for (const executionId of settledIds) {
			const detailRes = await this.send(`rest/executions/${executionId}`);
			const { body: detailBody, text: detailText } = await parseJsonBody(detailRes);
			if (!detailRes.ok()) {
				throw new Error(
					`GET rest/executions/${executionId} failed (${detailRes.status()}): ${detailText.slice(0, 400)}`,
				);
			}
			const detail = unwrapData(detailBody);
			const finished = Boolean(detail.finished);
			const status = typeof detail.status === 'string' ? detail.status : '';
			const parsedData: unknown =
				typeof detail.data === 'string' ? flatted.parse(detail.data) : detail.data;
			const resultData =
				isRecord(parsedData) && isRecord(parsedData.resultData) ? parsedData.resultData : null;
			const runData = resultData && isRecord(resultData.runData) ? resultData.runData : {};
			summaries.push({ executionId, status, finished, runData });
		}

		return summaries;
	}

	async waitForClusterInstances(
		predicate: (info: ClusterInfoResponse) => boolean,
		timeoutMs = 60_000,
	): Promise<ClusterInfoResponse> {
		const deadline = Date.now() + timeoutMs;
		let lastInfo: ClusterInfoResponse | undefined;

		while (Date.now() < deadline) {
			const response = await this.send('rest/instance-registry');
			const { body, text } = await parseJsonBody(response);
			if (!response.ok()) {
				throw new Error(
					`GET rest/instance-registry failed (${response.status()}): ${text.slice(0, 400)}`,
				);
			}
			const data = unwrapData(body);
			if (Array.isArray(data.instances)) {
				lastInfo = data as unknown as ClusterInfoResponse;
				if (predicate(lastInfo)) {
					return lastInfo;
				}
			}
			await sleep(500);
		}

		throw new Error(
			`Cluster registry did not satisfy expected topology within ${timeoutMs}ms. Last response: ${JSON.stringify(lastInfo)}`,
		);
	}

	async downloadBinaryData(binaryDataId: string): Promise<string> {
		const params = new URLSearchParams({ id: binaryDataId, action: 'download' });
		const response = await this.send(`rest/binary-data?${params.toString()}`);
		const text = await response.text();
		if (!response.ok()) {
			throw new Error(
				`GET rest/binary-data failed (${response.status()}) for id "${binaryDataId}": ${text.slice(0, 400)}`,
			);
		}
		return text;
	}
}

export function extractBinaryDataId(
	runData: Record<string, unknown>,
	nodeName: string,
	binaryPropertyName: string,
): string {
	const nodeRuns = runData[nodeName];
	const firstRun = Array.isArray(nodeRuns) ? nodeRuns[0] : null;
	const data = isRecord(firstRun) && isRecord(firstRun.data) ? firstRun.data : null;
	const main = data && Array.isArray(data.main) ? data.main : null;
	const firstBranch = main && Array.isArray(main[0]) ? main[0] : null;
	const firstItem = firstBranch && isRecord(firstBranch[0]) ? firstBranch[0] : null;
	const binary = firstItem && isRecord(firstItem.binary) ? firstItem.binary : null;
	const prop = binary && isRecord(binary[binaryPropertyName]) ? binary[binaryPropertyName] : null;
	const id = prop && typeof prop.id === 'string' ? prop.id : '';
	if (!id) {
		throw new Error(
			`No binary data id found at runData["${nodeName}"][0].data.main[0][0].binary["${binaryPropertyName}"]`,
		);
	}
	return id;
}

// -- Kubernetes helpers -------------------------------------------------------

async function kubectl(
	kubeConfigPath: string,
	args: string[],
	timeoutMs = 30_000,
): Promise<string> {
	const { stdout } = await execFileAsync('kubectl', args, {
		env: { ...process.env, KUBECONFIG: kubeConfigPath },
		encoding: 'utf8',
		maxBuffer: 20 * 1024 * 1024,
		timeout: timeoutMs,
	});
	return stdout;
}

async function helmCli(
	kubeConfigPath: string,
	args: string[],
	timeoutMs = 30_000,
): Promise<string> {
	const { stdout } = await execFileAsync('helm', args, {
		env: { ...process.env, KUBECONFIG: kubeConfigPath },
		encoding: 'utf8',
		maxBuffer: 20 * 1024 * 1024,
		timeout: timeoutMs,
	});
	return stdout;
}

/** Return Running, Ready, non-terminating pods matching `selector` with their UID and container images. */
export async function getReadyPodDetails(
	kubeConfigPath: string,
	selector: string,
): Promise<HelmPodSummary[]> {
	const raw = await kubectl(kubeConfigPath, ['get', 'pods', '-l', selector, '-o', 'json']);
	return parsePodStatuses(raw)
		.filter((pod) => pod.ready)
		.map(({ name, uid, containers }) => ({ name, uid, containers }));
}

/**
 * Delete a pod and wait until Kubernetes creates a ready replacement pod,
 * terminates the deleted pod, and (when provided) serves HTTP 200 on `readinessUrl`.
 */
export async function deletePodAndWaitForReplacement(
	kubeConfigPath: string,
	options: {
		selector: string;
		pod: HelmPodSummary;
		initialPodUids: ReadonlySet<string>;
		readinessUrl?: string;
		timeoutMs?: number;
		pollMs?: number;
	},
): Promise<HelmPodReplacementResult> {
	const timeoutMs = options.timeoutMs ?? 180_000;
	const pollMs = options.pollMs ?? 500;
	const deleteStartedAt = Date.now();
	const deadline = deleteStartedAt + timeoutMs;

	await kubectl(
		kubeConfigPath,
		['delete', 'pod', options.pod.name, '--wait=false'],
		Math.min(30_000, timeoutMs),
	);

	let replacementCreatedAt: number | undefined;
	let podReadyAt: number | undefined;
	let oldPodTerminatedAt: number | undefined;
	let readyReplacementPod: HelmPodStatus | undefined;
	let lastPods: HelmPodStatus[] = [];
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) break;
		try {
			const raw = await kubectl(
				kubeConfigPath,
				['get', 'pods', '-l', options.selector, '-o', 'json'],
				Math.min(30_000, Math.max(1_000, remainingMs)),
			);
			const now = Date.now();
			lastPods = parsePodStatuses(raw);
			lastError = undefined;

			const state = evaluatePodReplacement(lastPods, options.pod.uid, options.initialPodUids);
			if (state.replacementPod && replacementCreatedAt === undefined) {
				replacementCreatedAt = now;
			}
			if (state.readyReplacementPod) {
				podReadyAt ??= now;
			} else {
				podReadyAt = undefined;
			}
			if (state.oldPodPresent) {
				oldPodTerminatedAt = undefined;
			} else {
				oldPodTerminatedAt ??= now;
			}

			if (state.readyReplacementPod && !state.oldPodPresent) {
				readyReplacementPod = state.readyReplacementPod;
				break;
			}
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}

		const waitMs = Math.min(pollMs, Math.max(0, deadline - Date.now()));
		if (waitMs > 0) {
			await sleep(waitMs);
		}
	}

	if (!readyReplacementPod || podReadyAt === undefined || oldPodTerminatedAt === undefined) {
		const podSummary = lastPods
			.map(
				(pod) =>
					`${pod.name} (uid=${pod.uid}, phase=${pod.phase}, ready=${pod.ready}, terminating=${pod.terminating})`,
			)
			.join('; ');
		const errorDetail = lastError ? ` Last kubectl error: ${lastError}` : '';
		throw new Error(
			`Replacement for pod ${options.pod.name} (selector "${options.selector}") did not become ready and replace the deleted pod within ${timeoutMs}ms. Pods: [${podSummary}].${errorDetail}`,
		);
	}

	if (options.readinessUrl) {
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) {
			throw new Error(
				`Timed out before checking readiness endpoint ${options.readinessUrl}/healthz/readiness after pod ${options.pod.name} replacement`,
			);
		}
		await pollHealthEndpoint(options.readinessUrl, remainingMs, undefined, pollMs);
	}

	const readyCompleteAt = Date.now();

	return {
		deletedPod: options.pod,
		replacementPod: {
			name: readyReplacementPod.name,
			uid: readyReplacementPod.uid,
			containers: readyReplacementPod.containers,
		},
		replacementCreatedMs: (replacementCreatedAt ?? podReadyAt) - deleteStartedAt,
		podReadyMs: podReadyAt - deleteStartedAt,
		oldPodTerminatedMs: oldPodTerminatedAt - deleteStartedAt,
		readinessDurationMs: readyCompleteAt - deleteStartedAt,
	};
}

/** Record pod replacement and readiness durations in Playwright test annotations and output. */
export function recordPodReplacementMetrics(
	component: 'worker' | 'webhook-processor',
	result: HelmPodReplacementResult,
): void {
	test.info().annotations.push(
		{ type: `${component}-deleted-pod`, description: result.deletedPod.name },
		{ type: `${component}-replacement-pod`, description: result.replacementPod.name },
		{
			type: `${component}-replacement-created-ms`,
			description: String(result.replacementCreatedMs),
		},
		{
			type: `${component}-pod-ready-ms`,
			description: String(result.podReadyMs),
		},
		{
			type: `${component}-old-pod-terminated-ms`,
			description: String(result.oldPodTerminatedMs),
		},
		{
			type: `${component}-readiness-duration-ms`,
			description: String(result.readinessDurationMs),
		},
	);
	console.log(
		`[helm-replacement] component=${component} deleted=${result.deletedPod.name} replacement=${result.replacementPod.name} replacementCreatedMs=${result.replacementCreatedMs} podReadyMs=${result.podReadyMs} oldPodTerminatedMs=${result.oldPodTerminatedMs} readinessDurationMs=${result.readinessDurationMs}`,
	);
}

/** Return the UID of a PersistentVolumeClaim in the active namespace. */
export async function getPvcUid(kubeConfigPath: string, pvcName: string): Promise<string> {
	return (
		await kubectl(kubeConfigPath, ['get', 'pvc', pvcName, '-o', 'jsonpath={.metadata.uid}'])
	).trim();
}

/** Return the current Helm release revision number (e.g. 1 after install, 2 after upgrade). */
export async function getHelmReleaseRevision(
	kubeConfigPath: string,
	releaseName = 'n8n',
): Promise<number> {
	const raw = await helmCli(kubeConfigPath, ['status', releaseName, '-o', 'json']);
	const parsed: unknown = JSON.parse(raw);
	if (!isRecord(parsed) || typeof parsed.version !== 'number') {
		throw new Error(`Unexpected helm status output for "${releaseName}": ${raw.slice(0, 300)}`);
	}
	return parsed.version;
}

/** Match an execution log message for an exact execution ID (and optional Bull job ID). */
export function executionLogPattern(
	prefix: 'Enqueued execution' | 'Worker started execution' | 'Worker finished execution',
	executionId: string,
	jobId?: string,
): RegExp {
	const escapedId = executionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	if (jobId === undefined) {
		return new RegExp(`${prefix} ${escapedId}\\b`);
	}
	const escapedJobId = jobId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`${prefix} ${escapedId} \\(job ${escapedJobId}\\)`);
}

/** Read the monotonic Bull job counter (`bull:jobs:id`) from the cluster's Redis fixture. */
export async function readRedisBullJobCounter(kubeConfigPath: string): Promise<number> {
	const raw = (
		await kubectl(kubeConfigPath, [
			'exec',
			'deployment/redis',
			'--',
			'redis-cli',
			'--raw',
			'GET',
			'bull:jobs:id',
		])
	).trim();
	if (raw === '') {
		return 0;
	}
	if (!/^\d+$/.test(raw)) {
		throw new Error(`Unexpected Redis bull:jobs:id value: "${raw}"`);
	}
	return Number.parseInt(raw, 10);
}

function matchesLogNeedle(logs: string, needle: string | RegExp): boolean {
	return typeof needle === 'string' ? logs.includes(needle) : needle.test(logs);
}

function formatLogNeedle(needle: string | RegExp): string {
	return typeof needle === 'string' ? needle : needle.toString();
}

/** Return sorted names of all pods matching `selector`, regardless of phase or readiness. */
export async function getPodsBySelector(
	kubeConfigPath: string,
	selector: string,
): Promise<string[]> {
	const raw = await kubectl(kubeConfigPath, [
		'get',
		'pods',
		'-l',
		selector,
		'-o',
		'jsonpath={.items[*].metadata.name}',
	]);
	return raw.trim().split(/\s+/).filter(Boolean).sort();
}

export async function getPodLogs(
	kubeConfigPath: string,
	podName: string,
	container?: string,
): Promise<string> {
	const args = ['logs', podName];
	if (container) {
		args.push('-c', container);
	}
	return await kubectl(kubeConfigPath, args);
}

export async function waitForPodLogsContaining(
	kubeConfigPath: string,
	podName: string,
	expectedNeedles: Array<string | RegExp>,
	options: { container?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<string> {
	const timeoutMs = options.timeoutMs ?? 20_000;
	const pollMs = options.pollMs ?? 500;
	const deadline = Date.now() + timeoutMs;
	let lastLogs = '';
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		try {
			lastLogs = await getPodLogs(kubeConfigPath, podName, options.container);
			lastError = undefined;
			if (expectedNeedles.every((needle) => matchesLogNeedle(lastLogs, needle))) {
				return lastLogs;
			}
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		await sleep(pollMs);
	}

	const missing = expectedNeedles
		.filter((needle) => !matchesLogNeedle(lastLogs, needle))
		.map(formatLogNeedle);
	const errorDetail = lastError ? `\nLast kubectl error: ${lastError}` : '';
	throw new Error(
		`Pod ${podName} logs did not contain ${JSON.stringify(missing)} within ${timeoutMs}ms.${errorDetail}\nTail:\n${lastLogs.slice(-2000)}`,
	);
}

export async function waitForAnyPodLogContaining(
	kubeConfigPath: string,
	podNames: string[],
	expectedNeedle: string | RegExp,
	options: { container?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<{ matchingPods: string[]; logsByPod: Record<string, string> }> {
	const timeoutMs = options.timeoutMs ?? 20_000;
	const pollMs = options.pollMs ?? 500;
	const deadline = Date.now() + timeoutMs;
	let logsByPod: Record<string, string> = {};
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		logsByPod = {};
		const matchingPods: string[] = [];
		let iterationError: string | undefined;
		for (const podName of podNames) {
			try {
				const logs = await getPodLogs(kubeConfigPath, podName, options.container);
				logsByPod[podName] = logs;
				if (matchesLogNeedle(logs, expectedNeedle)) {
					matchingPods.push(podName);
				}
			} catch (error) {
				iterationError = error instanceof Error ? error.message : String(error);
			}
		}
		lastError = iterationError;
		if (matchingPods.length > 0) {
			return { matchingPods, logsByPod };
		}
		await sleep(pollMs);
	}

	const errorDetail = lastError ? ` Last kubectl error: ${lastError}` : '';
	throw new Error(
		`None of pods [${podNames.join(', ')}] logged ${JSON.stringify(formatLogNeedle(expectedNeedle))} within ${timeoutMs}ms.${errorDetail}`,
	);
}

export async function waitForMainPodsToEnqueueExecutions(
	kubeConfigPath: string,
	podNames: string[],
	executionIds: string[],
	options: { container?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<Record<string, string>> {
	const timeoutMs = options.timeoutMs ?? 20_000;
	const pollMs = options.pollMs ?? 500;
	const deadline = Date.now() + timeoutMs;
	const patternsById = executionIds.map((id) => ({
		id,
		pattern: executionLogPattern('Enqueued execution', id),
	}));
	let lastLogsByPod: Record<string, string> = {};
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		lastLogsByPod = {};
		const matchedByPod: Record<string, string> = {};
		const claimedIds = new Set<string>();
		let iterationError: string | undefined;

		for (const podName of podNames) {
			try {
				const logs = await getPodLogs(kubeConfigPath, podName, options.container);
				lastLogsByPod[podName] = logs;
				const matched = patternsById.find(
					({ id, pattern }) => !claimedIds.has(id) && pattern.test(logs),
				);
				if (matched) {
					matchedByPod[podName] = matched.id;
					claimedIds.add(matched.id);
				}
			} catch (error) {
				iterationError = error instanceof Error ? error.message : String(error);
			}
		}
		lastError = iterationError;

		if (Object.keys(matchedByPod).length === podNames.length) {
			return matchedByPod;
		}
		await sleep(pollMs);
	}

	const summaries = podNames
		.map((podName) => `--- ${podName} ---\n${(lastLogsByPod[podName] ?? '').slice(-1000)}`)
		.join('\n');
	const errorDetail = lastError ? `\nLast kubectl error: ${lastError}` : '';
	throw new Error(
		`Expected each main pod [${podNames.join(', ')}] to enqueue a distinct execution from [${executionIds.join(', ')}] within ${timeoutMs}ms.${errorDetail}\n${summaries}`,
	);
}

export function createHelmS3Client(s3: HelmS3Config): S3Client {
	return new S3Client(s3.endpoint, {
		region: s3.region,
		credentials: s3.credentials,
	});
}

// -- Attached vs self-managed stack lifecycle ---------------------------------

function isHelmMainPodEndpoint(value: unknown): value is HelmMainPodEndpoint {
	return isRecord(value) && typeof value.name === 'string' && typeof value.url === 'string';
}

function parseHelmStackInfoFile(filePath: string): HelmStackInfo {
	const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
	if (
		!isRecord(parsed) ||
		typeof parsed.baseUrl !== 'string' ||
		typeof parsed.kubeConfigPath !== 'string' ||
		typeof parsed.example !== 'string'
	) {
		throw new Error(`Invalid Helm stack info JSON in ${filePath}`);
	}
	const mainPods = Array.isArray(parsed.mainPods)
		? parsed.mainPods.filter(isHelmMainPodEndpoint)
		: [];
	const mainUrls = Array.isArray(parsed.mainUrls)
		? parsed.mainUrls.filter((entry): entry is string => typeof entry === 'string')
		: mainPods.map((pod) => pod.url);
	const s3 =
		isRecord(parsed.s3) &&
		typeof parsed.s3.endpoint === 'string' &&
		typeof parsed.s3.bucket === 'string' &&
		typeof parsed.s3.region === 'string' &&
		isRecord(parsed.s3.credentials) &&
		typeof parsed.s3.credentials.accessKeyId === 'string' &&
		typeof parsed.s3.credentials.secretAccessKey === 'string'
			? {
					endpoint: parsed.s3.endpoint,
					bucket: parsed.s3.bucket,
					region: parsed.s3.region,
					credentials: {
						accessKeyId: parsed.s3.credentials.accessKeyId,
						secretAccessKey: parsed.s3.credentials.secretAccessKey,
					},
				}
			: undefined;

	return {
		baseUrl: parsed.baseUrl,
		kubeConfigPath: parsed.kubeConfigPath,
		example: parsed.example,
		profile: typeof parsed.profile === 'string' ? (parsed.profile as HelmProfileName) : undefined,
		mainUrls,
		mainPods,
		webhookUrl: typeof parsed.webhookUrl === 'string' ? parsed.webhookUrl : undefined,
		s3,
		n8nImage: typeof parsed.n8nImage === 'string' ? parsed.n8nImage : undefined,
		upgradeTargetImage:
			typeof parsed.upgradeTargetImage === 'string' ? parsed.upgradeTargetImage : undefined,
		helmChartRepo: typeof parsed.helmChartRepo === 'string' ? parsed.helmChartRepo : undefined,
		helmChartRef: typeof parsed.helmChartRef === 'string' ? parsed.helmChartRef : undefined,
	};
}

function readAttachedStackInfo(): HelmStackInfo | undefined {
	const infoPath = process.env.N8N_HELM_STACK_INFO?.trim();
	if (infoPath) {
		return parseHelmStackInfoFile(infoPath);
	}
	return undefined;
}

async function attachFailureDiagnostics(kubeConfigPath: string): Promise<void> {
	const testInfo = test.info();
	const snapshots: Array<[string, string[]]> = [
		['k8s-pods.txt', ['get', 'pods', '-o', 'wide']],
		['k8s-services.txt', ['get', 'svc', '-o', 'wide']],
		['k8s-pvc.txt', ['get', 'pvc', '-o', 'wide']],
		['k8s-events.txt', ['get', 'events', '--sort-by=.lastTimestamp']],
		[
			'k8s-n8n-logs.txt',
			['logs', '-l', 'app.kubernetes.io/name=n8n', '--all-containers', '--tail=200'],
		],
		['k8s-localstack-logs.txt', ['logs', '-l', 'app=localstack', '--all-containers', '--tail=200']],
	];

	for (const [name, args] of snapshots) {
		try {
			const output = await kubectl(kubeConfigPath, args);
			if (output.trim()) {
				await testInfo.attach(name, { body: output, contentType: 'text/plain' });
			}
		} catch {
			// Best-effort failure diagnostics
		}
	}

	try {
		const history = await helmCli(kubeConfigPath, ['history', 'n8n']);
		if (history.trim()) {
			await testInfo.attach('helm-history.txt', { body: history, contentType: 'text/plain' });
		}
	} catch {
		// Best-effort failure diagnostics
	}
}

const PLAIN_EXAMPLE_PROFILES = new Set<HelmProfileName>(['standalone', 'minimal']);

/**
 * Run a Helm profile spec against an attached Helm stack (`N8N_HELM_STACK_INFO`)
 * or boot and tear down a self-managed K3s + Helm stack for `profile`.
 */
export async function withHelmProfile(
	profile: HelmProfileName,
	run: (ctx: HelmProfileContext) => Promise<void>,
): Promise<void> {
	const attached = readAttachedStackInfo();
	const matchesPlainExample =
		attached !== undefined &&
		attached.profile === undefined &&
		PLAIN_EXAMPLE_PROFILES.has(profile) &&
		attached.example === profile;
	if (attached && attached.profile !== profile && !matchesPlainExample) {
		const actual = attached.profile
			? `profile "${attached.profile}"`
			: `example "${attached.example}" (no profile)`;
		throw new Error(`Attached Helm stack runs ${actual}, but this spec requires "${profile}"`);
	}
	let ownedStack: HelmStack | undefined;
	let info: HelmStackInfo | undefined = attached;
	let probe: HelmProbe | undefined;

	try {
		if (!info) {
			await test.step(`Start Helm stack (${profile})`, async () => {
				ownedStack = await createHelmStack({ profile });
				info = ownedStack;
			});
		}

		if (!info) {
			throw new Error(`Helm stack for profile "${profile}" failed to initialize`);
		}
		const activeInfo = info;

		let version = 'unknown';
		await test.step('Sign in', async () => {
			probe = await HelmProbe.create(activeInfo.baseUrl);
			const result = await probe.signIn();
			version = result.version;
		});

		if (!probe) {
			throw new Error('Helm probe failed to initialize');
		}
		await run({ info: activeInfo, probe, version });
	} catch (error) {
		if (info?.kubeConfigPath) {
			await attachFailureDiagnostics(info.kubeConfigPath);
		}
		throw error;
	} finally {
		await probe?.dispose().catch(() => undefined);
		await ownedStack?.stop().catch(() => undefined);
	}
}
