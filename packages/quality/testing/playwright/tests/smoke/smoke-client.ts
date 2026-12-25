import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import { request, type APIRequestContext, type APIResponse } from '@playwright/test';
import flatted from 'flatted';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RESTART_WORKFLOW_PREFIX = 'Smoke Restart Persistence';
export const RESTART_CREDENTIAL_PREFIX = 'Smoke Restart Credential';

export function restartCredentialHeaderName(marker: string): string {
	return `x-smoke-restart-${marker}`;
}

export interface SmokeConfig {
	baseUrl: string;
	ownerEmail: string;
	ownerPassword: string;
	ownerFirstName: string;
	ownerLastName: string;
	externalUrl?: string;
	internalBaseUrl?: string;
	assistantEnabled: boolean;
	stateFile: string;
	channel: string;
	profile: string;
}

export interface SmokeRequestOptions {
	method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
	headers?: Record<string, string>;
	data?: unknown;
	timeout?: number;
}

export interface SmokeWorkflowSummary {
	id: string;
	name: string;
	versionId: string;
	active: boolean;
	isArchived?: boolean;
	updatedAt?: string;
}

export interface SmokeCredentialSummary {
	id: string;
	name: string;
	type: string;
}

export interface SmokeCredentialDetail extends SmokeCredentialSummary {
	data?: Record<string, unknown>;
}

export interface SmokeExecutionSummary {
	id: string;
	workflowId: string;
	status: string;
	mode: string;
	finished: boolean;
	startedAt?: string;
	createdAt?: string;
}

export interface SmokeExecutionDetail extends SmokeExecutionSummary {
	runData: Record<string, unknown>;
	errorMessage?: string;
}

export interface SmokeWaitForExecutionOptions {
	timeoutMs?: number;
	pollIntervalMs?: number;
	mode?: 'manual' | 'webhook' | 'trigger';
	expectedStatus?: 'success' | 'error' | 'any';
	excludeIds?: ReadonlySet<string>;
}

export interface SmokeRestartState {
	marker: string;
	workflowId: string;
	workflowName: string;
	credentialId: string;
	credentialName: string;
	executionId: string;
}

export type SmokeStorageState = Awaited<ReturnType<APIRequestContext['storageState']>>;

export function normalizeBaseUrl(baseUrl: string): string {
	return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

function normalizeRelativePath(relativePath: string): string {
	return relativePath.replace(/^\/+/, '');
}

function defaultStateFile(baseUrl: string): string {
	const digest = createHash('sha256').update(normalizeBaseUrl(baseUrl)).digest('hex').slice(0, 12);
	return path.join(os.tmpdir(), `n8n-smoke-restart-state-${digest}.json`);
}

export function resolveSmokeConfig(env: NodeJS.ProcessEnv = process.env): SmokeConfig {
	const baseUrl = env.N8N_BASE_URL?.trim() || 'http://localhost:5678';
	return {
		baseUrl: baseUrl.replace(/\/+$/, ''),
		ownerEmail: env.SMOKE_OWNER_EMAIL?.trim() || 'smoke-owner@example.com',
		ownerPassword: env.SMOKE_OWNER_PASSWORD || 'SmokeTest123!',
		ownerFirstName: env.SMOKE_OWNER_FIRST_NAME?.trim() || 'Smoke',
		ownerLastName: env.SMOKE_OWNER_LAST_NAME?.trim() || 'Owner',
		externalUrl: env.SMOKE_EXTERNAL_URL?.trim() || undefined,
		internalBaseUrl: env.SMOKE_INTERNAL_BASE_URL?.trim() || undefined,
		assistantEnabled: env.SMOKE_ASSISTANT_ENABLED === 'true',
		stateFile: env.SMOKE_STATE_FILE?.trim() || defaultStateFile(baseUrl),
		channel: env.SMOKE_CHANNEL?.trim() || 'local',
		profile: env.SMOKE_PROFILE?.trim() || 'external',
	};
}

function unwrapData(body: unknown): Record<string, unknown> {
	if (!isRecord(body)) return {};
	if (isRecord(body.data)) return body.data;
	return body;
}

function unwrapArray(body: unknown): unknown[] {
	if (Array.isArray(body)) return body;
	if (!isRecord(body)) return [];
	if (Array.isArray(body.data)) return body.data;
	if (isRecord(body.data) && Array.isArray(body.data.results)) return body.data.results;
	if (Array.isArray(body.results)) return body.results;
	return [];
}

function toIdString(value: unknown): string {
	if (typeof value === 'string') return value;
	if (typeof value === 'number') return String(value);
	return '';
}

async function parseJsonBody(response: APIResponse): Promise<{ body: unknown; text: string }> {
	const text = await response.text();
	try {
		return { body: JSON.parse(text), text };
	} catch {
		return { body: null, text };
	}
}

function extractErrorMessage(resultData: Record<string, unknown> | null): string | undefined {
	if (!resultData) return undefined;
	if (isRecord(resultData.error) && typeof resultData.error.message === 'string') {
		return resultData.error.message;
	}
	if (isRecord(resultData.runData)) {
		for (const runs of Object.values(resultData.runData)) {
			if (!Array.isArray(runs)) continue;
			for (const run of runs) {
				if (isRecord(run) && isRecord(run.error) && typeof run.error.message === 'string') {
					return run.error.message;
				}
			}
		}
	}
	return undefined;
}

/**
 * Extracts JSON payloads from a node's execution runData entry.
 */
export function extractNodeJsonItems(
	runData: Record<string, unknown>,
	nodeName: string,
	outputIndex = 0,
): Array<Record<string, unknown>> {
	const nodeRuns = runData[nodeName];
	if (!Array.isArray(nodeRuns) || nodeRuns.length === 0) return [];
	const lastRun = nodeRuns[nodeRuns.length - 1];
	if (!isRecord(lastRun) || !isRecord(lastRun.data)) return [];
	const mainOutputs = lastRun.data.main;
	if (!Array.isArray(mainOutputs)) return [];
	const branch = mainOutputs[outputIndex];
	if (!Array.isArray(branch)) return [];

	const items: Array<Record<string, unknown>> = [];
	for (const entry of branch) {
		if (isRecord(entry) && isRecord(entry.json)) {
			items.push(entry.json);
		}
	}
	return items;
}

/**
 * External-URL REST client for smoke tests.
 * Uses only public n8n health, REST, and webhook endpoints (no e2e controller, no n8n-containers).
 */
export class SmokeClient {
	readonly baseUrl: string;
	readonly config: SmokeConfig;
	private authenticatedSession?: { version: string; settings: Record<string, unknown> };
	private cachedEndpointWebhook?: string;

	private constructor(
		config: SmokeConfig,
		private readonly context: APIRequestContext,
	) {
		this.config = config;
		this.baseUrl = normalizeBaseUrl(config.baseUrl);
	}

	static async create(config: SmokeConfig = resolveSmokeConfig()): Promise<SmokeClient> {
		const normalized = normalizeBaseUrl(config.baseUrl);
		const context = await request.newContext({
			baseURL: normalized,
			ignoreHTTPSErrors: true,
		});
		return new SmokeClient(config, context);
	}

	async dispose(): Promise<void> {
		await this.context.dispose();
	}

	async getStorageState(): Promise<SmokeStorageState> {
		return await this.context.storageState();
	}

	async fetch(relativePath: string, options: SmokeRequestOptions = {}): Promise<APIResponse> {
		const method = options.method ?? 'GET';
		const maxRetries = method === 'GET' || method === 'HEAD' ? 3 : 0;

		return await this.context.fetch(normalizeRelativePath(relativePath), {
			method,
			headers: options.headers,
			data: options.data,
			timeout: options.timeout,
			maxRetries,
		});
	}

	/** Polls readiness until n8n accepts requests. */
	async waitForReady(timeoutMs = 30_000): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		let lastError = 'no response';

		while (Date.now() < deadline) {
			try {
				const res = await this.fetch('healthz/readiness');
				if (res.ok()) return;
				if (res.status() === 404) {
					const fallback = await this.fetch('healthz');
					if (fallback.ok()) return;
					lastError = `GET healthz returned ${fallback.status()}`;
				} else {
					lastError = `GET healthz/readiness returned ${res.status()}`;
				}
			} catch (error) {
				lastError = error instanceof Error ? error.message : String(error);
			}
			await sleep(250);
		}

		throw new Error(
			`n8n at ${this.baseUrl} did not become ready within ${timeoutMs}ms (${lastError})`,
		);
	}

	async getSettings(): Promise<Record<string, unknown>> {
		const res = await this.fetch('rest/settings');
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(`GET rest/settings failed (${res.status()}): ${text.slice(0, 300)}`);
		}
		return unwrapData(body);
	}

	async getModuleSettings(): Promise<Record<string, unknown>> {
		const res = await this.fetch('rest/module-settings');
		if (res.status() === 404) return {};
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(`GET rest/module-settings failed (${res.status()}): ${text.slice(0, 300)}`);
		}
		return unwrapData(body);
	}

	async needsOwnerSetup(): Promise<boolean> {
		const settings = await this.getSettings();
		const userManagement = isRecord(settings.userManagement) ? settings.userManagement : {};
		return userManagement.showSetupOnFirstLoad !== false;
	}

	/**
	 * Completes owner setup on a fresh instance (if needed), signs in, and
	 * suppresses first-run survey/callout modals so UI interactions stay deterministic.
	 */
	async ensureOwnerAndSignIn(): Promise<{ version: string; settings: Record<string, unknown> }> {
		if (this.authenticatedSession) {
			return this.authenticatedSession;
		}

		await this.waitForReady();

		if (await this.needsOwnerSetup()) {
			const setupRes = await this.fetch('rest/owner/setup', {
				method: 'POST',
				data: {
					email: this.config.ownerEmail,
					firstName: this.config.ownerFirstName,
					lastName: this.config.ownerLastName,
					password: this.config.ownerPassword,
				},
			});
			if (!setupRes.ok()) {
				const text = await setupRes.text();
				// Only tolerate 400/409 if another process already completed owner setup.
				const stillNeedsSetup = await this.needsOwnerSetup().catch(() => true);
				if (stillNeedsSetup || (setupRes.status() !== 400 && setupRes.status() !== 409)) {
					throw new Error(
						`POST rest/owner/setup failed (${setupRes.status()}): ${text.slice(0, 300)}`,
					);
				}
			}
		}

		await this.login();
		const settings = await this.getSettings();
		const version =
			typeof settings.versionCli === 'string' && settings.versionCli.length > 0
				? settings.versionCli
				: 'unknown';

		await this.dismissFirstRunPrompts(version);

		this.authenticatedSession = { version, settings };
		return this.authenticatedSession;
	}

	async login(): Promise<void> {
		let loginRes = await this.fetch('rest/login', {
			method: 'POST',
			data: {
				emailOrLdapLoginId: this.config.ownerEmail,
				password: this.config.ownerPassword,
			},
		});
		if (loginRes.status() === 400) {
			loginRes = await this.fetch('rest/login', {
				method: 'POST',
				data: {
					email: this.config.ownerEmail,
					password: this.config.ownerPassword,
				},
			});
		}
		const { body, text } = await parseJsonBody(loginRes);
		if (!loginRes.ok()) {
			throw new Error(`POST rest/login failed (${loginRes.status()}): ${text.slice(0, 300)}`);
		}
		const data = unwrapData(body);
		if (typeof data.id !== 'string' || data.id.length === 0) {
			throw new Error(`POST rest/login returned no user id: ${text.slice(0, 300)}`);
		}
	}

	/** Best-effort dismissal of first-run personalization survey and callouts. */
	async dismissFirstRunPrompts(n8nVersion = 'unknown'): Promise<void> {
		await this.fetch('rest/me/survey', {
			method: 'POST',
			data: {
				version: 'v4',
				personalization_survey_submitted_at: new Date().toISOString(),
				personalization_survey_n8n_version: n8nVersion,
				companySize: 'personalUser',
				role: 'engineering',
			},
		}).catch(() => undefined);

		await this.fetch('rest/me/settings', {
			method: 'PATCH',
			data: {
				dismissedCallouts: {
					MCP_JSON_NUDGE: true,
				},
			},
		}).catch(() => undefined);
	}

	async getWebhookEndpointPrefix(): Promise<string> {
		if (this.cachedEndpointWebhook) return this.cachedEndpointWebhook;
		const settings = await this.getSettings();
		this.cachedEndpointWebhook =
			typeof settings.endpointWebhook === 'string' && settings.endpointWebhook.length > 0
				? normalizeRelativePath(settings.endpointWebhook).replace(/\/+$/, '')
				: 'webhook';
		return this.cachedEndpointWebhook;
	}

	/**
	 * Resolves the webhook base URL reachable from inside n8n itself (for HTTP Request -> self-webhook).
	 */
	async resolveInternalWebhookUrl(webhookPath: string): Promise<string> {
		const cleanPath = normalizeRelativePath(webhookPath);
		const endpointWebhook = await this.getWebhookEndpointPrefix();
		if (this.config.internalBaseUrl) {
			return `${normalizeBaseUrl(this.config.internalBaseUrl)}${endpointWebhook}/${cleanPath}`;
		}

		const settings = await this.getSettings();
		const urlBaseWebhook =
			typeof settings.urlBaseWebhook === 'string' && settings.urlBaseWebhook.startsWith('http')
				? normalizeBaseUrl(settings.urlBaseWebhook)
				: this.baseUrl;

		return `${urlBaseWebhook}${endpointWebhook}/${cleanPath}`;
	}

	async createWorkflow(workflow: Record<string, unknown>): Promise<SmokeWorkflowSummary> {
		const res = await this.fetch('rest/workflows', {
			method: 'POST',
			data: workflow,
		});
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(`POST rest/workflows failed (${res.status()}): ${text.slice(0, 400)}`);
		}
		const data = unwrapData(body);
		const id = toIdString(data.id);
		if (!id) {
			throw new Error(`POST rest/workflows returned no workflow id: ${text.slice(0, 400)}`);
		}
		return {
			id,
			name: typeof data.name === 'string' ? data.name : '',
			versionId: typeof data.versionId === 'string' ? data.versionId : '',
			active: Boolean(data.active),
		};
	}

	async getWorkflow(workflowId: string): Promise<SmokeWorkflowSummary> {
		const res = await this.fetch(`rest/workflows/${workflowId}`);
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(
				`GET rest/workflows/${workflowId} failed (${res.status()}): ${text.slice(0, 400)}`,
			);
		}
		const data = unwrapData(body);
		return {
			id: toIdString(data.id),
			name: typeof data.name === 'string' ? data.name : '',
			versionId: typeof data.versionId === 'string' ? data.versionId : '',
			active: Boolean(data.active),
		};
	}

	async listWorkflows(): Promise<SmokeWorkflowSummary[]> {
		const res = await this.fetch('rest/workflows');
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(`GET rest/workflows failed (${res.status()}): ${text.slice(0, 400)}`);
		}
		return unwrapArray(body)
			.filter(isRecord)
			.map((item) => ({
				id: toIdString(item.id),
				name: typeof item.name === 'string' ? item.name : '',
				versionId: typeof item.versionId === 'string' ? item.versionId : '',
				active: Boolean(item.active),
				isArchived: Boolean(item.isArchived),
				updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
			}))
			.filter((item) => item.id.length > 0);
	}

	async activateWorkflow(workflowId: string, versionId: string): Promise<void> {
		let res = await this.fetch(`rest/workflows/${workflowId}/activate`, {
			method: 'POST',
			data: { versionId },
		});
		if (res.status() === 404 || res.status() === 405) {
			res = await this.fetch(`rest/workflows/${workflowId}`, {
				method: 'PATCH',
				data: { active: true, versionId },
			});
		}
		if (!res.ok()) {
			const text = await res.text();
			throw new Error(
				`Activate workflow ${workflowId} failed (${res.status()}): ${text.slice(0, 400)}`,
			);
		}
	}

	async deactivateWorkflow(workflowId: string): Promise<void> {
		let res = await this.fetch(`rest/workflows/${workflowId}/deactivate`, {
			method: 'POST',
		});
		if (res.status() === 404 || res.status() === 405) {
			const existing = await this.getWorkflow(workflowId);
			res = await this.fetch(`rest/workflows/${workflowId}`, {
				method: 'PATCH',
				data: { active: false, versionId: existing.versionId },
			});
		}
		if (!res.ok()) {
			const text = await res.text();
			throw new Error(
				`Deactivate workflow ${workflowId} failed (${res.status()}): ${text.slice(0, 400)}`,
			);
		}
	}

	async deleteWorkflowSafe(workflowId: string): Promise<void> {
		await this.deactivateWorkflow(workflowId).catch(() => undefined);
		await this.fetch(`rest/workflows/${workflowId}/archive`, { method: 'POST' }).catch(
			() => undefined,
		);
		await this.fetch(`rest/workflows/${workflowId}`, { method: 'DELETE' }).catch(() => undefined);
	}

	async createCredential(credential: {
		name: string;
		type: string;
		data: Record<string, unknown>;
	}): Promise<SmokeCredentialSummary> {
		const res = await this.fetch('rest/credentials', {
			method: 'POST',
			data: credential,
		});
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(`POST rest/credentials failed (${res.status()}): ${text.slice(0, 400)}`);
		}
		const data = unwrapData(body);
		const id = toIdString(data.id);
		if (!id) {
			throw new Error(`POST rest/credentials returned no credential id: ${text.slice(0, 400)}`);
		}
		return {
			id,
			name: typeof data.name === 'string' ? data.name : credential.name,
			type: typeof data.type === 'string' ? data.type : credential.type,
		};
	}

	async getCredential(
		credentialId: string,
		options: { includeData?: boolean } = {},
	): Promise<SmokeCredentialDetail> {
		const query = options.includeData ? '?includeData=true' : '';
		const res = await this.fetch(`rest/credentials/${credentialId}${query}`);
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(
				`GET rest/credentials/${credentialId}${query} failed (${res.status()}): ${text.slice(0, 400)}`,
			);
		}
		const data = unwrapData(body);
		return {
			id: toIdString(data.id),
			name: typeof data.name === 'string' ? data.name : '',
			type: typeof data.type === 'string' ? data.type : '',
			data: isRecord(data.data) ? data.data : undefined,
		};
	}

	async listCredentials(): Promise<SmokeCredentialSummary[]> {
		const res = await this.fetch('rest/credentials');
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(`GET rest/credentials failed (${res.status()}): ${text.slice(0, 400)}`);
		}
		return unwrapArray(body)
			.filter(isRecord)
			.map((item) => ({
				id: toIdString(item.id),
				name: typeof item.name === 'string' ? item.name : '',
				type: typeof item.type === 'string' ? item.type : '',
			}))
			.filter((item) => item.id.length > 0);
	}

	async findCredentialByName(name: string): Promise<SmokeCredentialSummary> {
		const credentials = await this.listCredentials();
		const match = credentials.find((cred) => cred.name === name);
		if (!match) {
			throw new Error(`Credential "${name}" not found via GET rest/credentials`);
		}
		return match;
	}

	async deleteCredentialSafe(credentialId: string): Promise<void> {
		await this.fetch(`rest/credentials/${credentialId}`, { method: 'DELETE' }).catch(
			() => undefined,
		);
	}

	async cleanupArtifacts(artifacts: { workflowId?: string; credentialId?: string }): Promise<void> {
		if (artifacts.workflowId) await this.deleteWorkflowSafe(artifacts.workflowId);
		if (artifacts.credentialId) await this.deleteCredentialSafe(artifacts.credentialId);
	}

	async listExecutions(workflowId: string, limit = 10): Promise<SmokeExecutionSummary[]> {
		const params = new URLSearchParams({
			filter: JSON.stringify({ workflowId }),
			limit: String(limit),
		});
		const res = await this.fetch(`rest/executions?${params.toString()}`);
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(`GET rest/executions failed (${res.status()}): ${text.slice(0, 400)}`);
		}
		return unwrapArray(body)
			.filter(isRecord)
			.map((entry) => ({
				id: toIdString(entry.id),
				workflowId: toIdString(entry.workflowId),
				status: typeof entry.status === 'string' ? entry.status : '',
				mode: typeof entry.mode === 'string' ? entry.mode : '',
				finished: Boolean(entry.finished),
				startedAt: typeof entry.startedAt === 'string' ? entry.startedAt : undefined,
				createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : undefined,
			}))
			.filter((entry) => entry.id.length > 0);
	}

	async getExecution(executionId: string): Promise<SmokeExecutionDetail> {
		const res = await this.fetch(`rest/executions/${executionId}`);
		const { body, text } = await parseJsonBody(res);
		if (!res.ok()) {
			throw new Error(
				`GET rest/executions/${executionId} failed (${res.status()}): ${text.slice(0, 400)}`,
			);
		}
		const detail = unwrapData(body);
		const parsedData: unknown =
			typeof detail.data === 'string' ? flatted.parse(detail.data) : detail.data;
		const resultData =
			isRecord(parsedData) && isRecord(parsedData.resultData) ? parsedData.resultData : null;
		const runData = resultData && isRecord(resultData.runData) ? resultData.runData : {};

		return {
			id: toIdString(detail.id) || executionId,
			workflowId: toIdString(detail.workflowId),
			status: typeof detail.status === 'string' ? detail.status : '',
			mode: typeof detail.mode === 'string' ? detail.mode : '',
			finished: Boolean(detail.finished),
			startedAt: typeof detail.startedAt === 'string' ? detail.startedAt : undefined,
			createdAt: typeof detail.createdAt === 'string' ? detail.createdAt : undefined,
			runData,
			errorMessage: extractErrorMessage(resultData),
		};
	}

	async waitForExecution(
		workflowId: string,
		options: SmokeWaitForExecutionOptions = {},
	): Promise<SmokeExecutionDetail> {
		const timeoutMs = options.timeoutMs ?? 20_000;
		const pollIntervalMs = options.pollIntervalMs ?? 250;
		const expectedStatus = options.expectedStatus ?? 'success';
		const excludeIds = options.excludeIds ?? new Set<string>();
		const deadline = Date.now() + timeoutMs;

		let matched: SmokeExecutionSummary | undefined;

		while (Date.now() < deadline) {
			const executions = await this.listExecutions(workflowId, 20);
			for (const entry of executions) {
				if (excludeIds.has(entry.id)) continue;
				if (options.mode && entry.mode !== options.mode) continue;
				const isTerminal =
					entry.status === 'success' ||
					entry.status === 'error' ||
					entry.status === 'crashed' ||
					entry.status === 'canceled';
				if (!isTerminal) continue;
				matched = entry;
				break;
			}
			if (matched) break;
			await sleep(pollIntervalMs);
		}

		if (!matched) {
			throw new Error(
				`No finished execution for workflow ${workflowId} within ${timeoutMs}ms` +
					(options.mode ? ` (mode=${options.mode})` : ''),
			);
		}

		if (expectedStatus !== 'any' && matched.status !== expectedStatus) {
			const detail = await this.getExecution(matched.id).catch(() => undefined);
			const errDetail = detail?.errorMessage ? ` (${detail.errorMessage})` : '';
			throw new Error(
				`Execution ${matched.id} for workflow ${workflowId} finished with status "${matched.status}", expected "${expectedStatus}"${errDetail}`,
			);
		}

		return await this.getExecution(matched.id);
	}

	async triggerWebhook(
		webhookPath: string,
		options: SmokeRequestOptions & {
			query?: Record<string, string>;
			maxNotFoundRetries?: number;
			retryDelayMs?: number;
		} = {},
	): Promise<{ response: APIResponse; body: unknown; text: string }> {
		const maxNotFoundRetries = options.maxNotFoundRetries ?? 20;
		const retryDelayMs = options.retryDelayMs ?? 250;
		const queryString = options.query ? `?${new URLSearchParams(options.query).toString()}` : '';
		const endpointWebhook = await this.getWebhookEndpointPrefix();
		const targetPath = `${endpointWebhook}/${normalizeRelativePath(webhookPath)}${queryString}`;

		let lastResponse: APIResponse | undefined;
		for (let attempt = 0; attempt <= maxNotFoundRetries; attempt++) {
			lastResponse = await this.fetch(targetPath, {
				method: options.method ?? 'GET',
				headers: options.headers,
				data: options.data,
				timeout: options.timeout,
			});
			if (lastResponse.status() !== 404 || attempt === maxNotFoundRetries) {
				const parsed = await parseJsonBody(lastResponse);
				return { response: lastResponse, ...parsed };
			}
			await sleep(retryDelayMs);
		}

		const parsed = await parseJsonBody(lastResponse!);
		return { response: lastResponse!, ...parsed };
	}

	/** Polls a webhook path until n8n stops serving it (returns 404). */
	async waitForWebhookNotFound(
		webhookPath: string,
		options: { method?: 'GET' | 'POST'; timeoutMs?: number } = {},
	): Promise<number> {
		const timeoutMs = options.timeoutMs ?? 10_000;
		const deadline = Date.now() + timeoutMs;
		const endpointWebhook = await this.getWebhookEndpointPrefix();
		const targetPath = `${endpointWebhook}/${normalizeRelativePath(webhookPath)}`;
		let lastStatus = 0;

		while (Date.now() < deadline) {
			const res = await this.fetch(targetPath, { method: options.method ?? 'POST' });
			lastStatus = res.status();
			if (lastStatus === 404) return lastStatus;
			await sleep(250);
		}

		return lastStatus;
	}

	writeRestartState(state: SmokeRestartState): void {
		const dir = path.dirname(this.config.stateFile);
		mkdirSync(dir, { recursive: true });
		writeFileSync(this.config.stateFile, JSON.stringify(state, null, 2), 'utf8');
	}

	clearRestartState(): void {
		try {
			rmSync(this.config.stateFile, { force: true });
		} catch {
			// Best-effort cleanup.
		}
	}

	/**
	 * Reads pre-restart seeded state from disk, falling back to discovering the
	 * latest `Smoke Restart Persistence` workflow directly from n8n if the state
	 * file was not shared between phases.
	 */
	async loadRestartState(): Promise<SmokeRestartState> {
		if (existsSync(this.config.stateFile)) {
			const raw = readFileSync(this.config.stateFile, 'utf8');
			const parsed: unknown = JSON.parse(raw);
			if (
				isRecord(parsed) &&
				typeof parsed.marker === 'string' &&
				typeof parsed.workflowId === 'string' &&
				typeof parsed.workflowName === 'string' &&
				typeof parsed.credentialId === 'string' &&
				typeof parsed.credentialName === 'string' &&
				typeof parsed.executionId === 'string'
			) {
				return {
					marker: parsed.marker,
					workflowId: parsed.workflowId,
					workflowName: parsed.workflowName,
					credentialId: parsed.credentialId,
					credentialName: parsed.credentialName,
					executionId: parsed.executionId,
				};
			}
		}

		const workflows = await this.listWorkflows();
		const matchingWorkflows = workflows
			.filter((wf) => !wf.isArchived && wf.name.startsWith(RESTART_WORKFLOW_PREFIX))
			.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
		const seededWorkflow = matchingWorkflows[0];
		if (!seededWorkflow) {
			throw new Error(
				`No pre-restart state found at "${this.config.stateFile}" and no workflow starting with "${RESTART_WORKFLOW_PREFIX}" exists on ${this.baseUrl}. Run with SMOKE_PHASE=pre-restart first.`,
			);
		}

		const markerMatch = seededWorkflow.name.match(/\(([^)]+)\)$/);
		const marker = markerMatch?.[1] ?? '';
		const credentials = await this.listCredentials();
		const seededCredential = credentials.find(
			(cred) =>
				cred.name.startsWith(RESTART_CREDENTIAL_PREFIX) &&
				(marker.length === 0 || cred.name.includes(marker)),
		);
		if (!seededCredential) {
			throw new Error(
				`Found pre-restart workflow "${seededWorkflow.name}" but matching credential "${RESTART_CREDENTIAL_PREFIX}" was not found`,
			);
		}

		const executions = await this.listExecutions(seededWorkflow.id, 5);
		const seededExecution = executions.find((exec) => exec.status === 'success');
		if (!seededExecution) {
			throw new Error(
				`Found pre-restart workflow "${seededWorkflow.name}" but no successful execution was found`,
			);
		}

		return {
			marker,
			workflowId: seededWorkflow.id,
			workflowName: seededWorkflow.name,
			credentialId: seededCredential.id,
			credentialName: seededCredential.name,
			executionId: seededExecution.id,
		};
	}

	/** Cleans up any stale restart-persistence artifacts before seeding a fresh pair. */
	async cleanupPreviousRestartArtifacts(): Promise<void> {
		const workflows = await this.listWorkflows();
		for (const wf of workflows) {
			if (wf.name.startsWith(RESTART_WORKFLOW_PREFIX)) {
				await this.deleteWorkflowSafe(wf.id);
			}
		}

		const credentials = await this.listCredentials();
		for (const cred of credentials) {
			if (cred.name.startsWith(RESTART_CREDENTIAL_PREFIX)) {
				await this.deleteCredentialSafe(cred.id);
			}
		}
	}
}
