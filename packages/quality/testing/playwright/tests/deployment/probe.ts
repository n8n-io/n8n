import type { ClusterInfoResponse } from '@n8n/api-types';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import { expect, request, test, type APIRequestContext, type APIResponse } from '@playwright/test';
import flatted from 'flatted';
import { execFileSync } from 'node:child_process';
import type { N8NConfig, N8NStack } from 'n8n-containers/stack';
import { createN8NStack } from 'n8n-containers/stack';
import { N8NStartupError } from 'n8n-containers/services/n8n';
import { TEST_CONTAINER_IMAGES } from 'n8n-containers/test-containers';
import { nanoid } from 'nanoid';

const OWNER_EMAIL = 'deployment-probe@example.com';
const OWNER_PASSWORD = 'DeploymentProbe123';
const DEFAULT_OWNER: ProbeOwnerCredentials = {
	email: OWNER_EMAIL,
	firstName: 'Deployment',
	lastName: 'Probe',
	password: OWNER_PASSWORD,
};
const STANDARD_RUNNER_TITLE = 'n8n task runners';
const STANDARD_RUNNER_USER = 'runner';
const DISTROLESS_RUNNER_TITLE = 'n8n task runners (distroless)';
const DISTROLESS_RUNNER_USER = '65532:65532';

export interface ProbeOwnerCredentials {
	email: string;
	firstName: string;
	lastName: string;
	password: string;
}

export interface DeploymentProbeOptions {
	owner?: ProbeOwnerCredentials;
	browserId?: string;
	readinessTimeoutMs?: number;
	echoPrefix?: string;
}

export interface DeploymentRequestOptions {
	method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
	headers?: Record<string, string>;
	data?: unknown;
	timeout?: number;
}

export interface SignInOptions {
	expectExistingOwner?: boolean;
	readinessTimeoutMs?: number;
}

export interface SignInResult {
	version: string;
}

export interface HealthCheckResult {
	status: number;
	body: unknown;
	text: string;
	readinessStatus: number;
}

export interface SettingsResult {
	status: number;
	ok: boolean;
	data: Record<string, unknown>;
	text: string;
}

export interface EchoWebhookOptions {
	method?: 'GET' | 'POST';
	headerAuthCredential?: { id: string; name: string };
	echoPrefix?: string;
}

export interface EchoWebhookWorkflow {
	workflowId: string;
	webhookPath: string;
}

export interface WebhookTriggerOptions extends DeploymentRequestOptions {
	query?: Record<string, string>;
	retryNotFound?: boolean;
	maxNotFoundRetries?: number;
	retryDelayMs?: number;
	retryTimeoutMs?: number;
}

export interface WebhookResponse {
	status: number;
	ok: boolean;
	body: unknown;
	text: string;
}

export interface WebhookRunResult {
	workflowId: string;
	webhookPath: string;
	token: string;
	responseBody: Record<string, unknown>;
}

export interface WorkflowSnapshot {
	id: string;
	name: string;
	active: boolean;
}

export interface CredentialSnapshot {
	id: string;
	name: string;
	type: string;
	data: Record<string, unknown>;
}

export interface CodeRunResult {
	workflowId: string;
	webhookPath: string;
	responseBody: Record<string, unknown>;
}

export interface RunCodeNodesOptions {
	/** Run a Python Code node in addition to JavaScript (requires an external task runner). */
	python?: boolean;
}

export interface RunCodeNodesResult {
	js: CodeRunResult;
	python?: CodeRunResult;
}

export interface ReadExecutionOptions {
	timeoutMs?: number;
	pollIntervalMs?: number;
}

export interface ReadExecutionResult {
	executionId: string;
	status: string;
	finished: boolean;
	runData: Record<string, unknown>;
}

export interface ExecutionDetail extends ReadExecutionResult {
	workflowId: string;
}

export interface SettledExecutionResult extends ReadExecutionResult {
	error: unknown;
}

export interface BinaryRoundTripWorkflow {
	workflowId: string;
	webhookPath: string;
	payload: string;
	expectedExtracted: string;
}

export interface BinaryRoundTripResult {
	workflowId: string;
	webhookPath: string;
	payload: string;
	extracted: string;
}

export interface ContainerImageInfo {
	containerImage: string;
	imageId: string;
	architecture: string;
	user: string;
	labels: Record<string, string>;
	repoDigests: string[];
	repoTags: string[];
}

export interface DeploymentCellContext {
	stack: N8NStack;
	probe: DeploymentProbe;
	version: string;
}

export interface DeploymentCellOptions<TProbeOutput = unknown> {
	stack?: N8NConfig;
	probe: (ctx: DeploymentCellContext) => Promise<TProbeOutput>;
	check: (ctx: DeploymentCellContext & { probeOutput: TProbeOutput }) => Promise<void>;
	cleanup?: (stack: N8NStack) => Promise<void>;
}

function normalizeBaseUrl(baseUrl: string): string {
	return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

function normalizeRelativePath(relativePath: string): string {
	return relativePath.replace(/^\/+/, '');
}

function resolveReachableBaseUrl(stack: N8NStack): string {
	const url = new URL(normalizeBaseUrl(stack.baseUrl));
	const containerHost = stack.containers[0]?.getHost();
	if (url.hostname === 'localhost' && containerHost && containerHost !== 'localhost') {
		url.hostname = containerHost;
	}
	return normalizeBaseUrl(url.href);
}

function normalizeArch(arch: string): string {
	const normalized = arch.trim().toLowerCase();
	if (normalized === 'x64' || normalized === 'x86_64') return 'amd64';
	if (normalized === 'aarch64') return 'arm64';
	return normalized;
}

export function getExpectedArch(): string {
	return normalizeArch(process.env.DEPLOYMENT_ARCH || process.arch);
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
 * API-only probe for published n8n deployments (no browser, no e2e controller).
 * Uses relative paths against a normalized base URL so path prefixes and HTTPS
 * work without changes.
 */
export class DeploymentProbe {
	readonly baseUrl: string;
	private readonly cookies = new Map<string, string>();
	private readonly extraContexts = new Map<string, APIRequestContext>();
	private readonly owner: ProbeOwnerCredentials;
	private readonly browserId: string;
	private readonly readinessTimeoutMs: number;
	private readonly echoPrefix: string;

	private constructor(
		baseUrl: string,
		private readonly context: APIRequestContext,
		options: DeploymentProbeOptions = {},
	) {
		this.baseUrl = baseUrl;
		this.owner = options.owner ?? DEFAULT_OWNER;
		this.browserId = options.browserId ?? 'deployment-probe';
		this.readinessTimeoutMs = options.readinessTimeoutMs ?? 15_000;
		this.echoPrefix = options.echoPrefix ?? 'probe';
	}

	static async create(
		baseUrl: string,
		options: DeploymentProbeOptions = {},
	): Promise<DeploymentProbe> {
		const normalized = normalizeBaseUrl(baseUrl);
		const context = await request.newContext({
			baseURL: normalized,
			ignoreHTTPSErrors: true,
		});
		return new DeploymentProbe(normalized, context, options);
	}

	async dispose(): Promise<void> {
		const contexts = [this.context, ...this.extraContexts.values()];
		this.extraContexts.clear();
		const results = await Promise.allSettled(contexts.map(async (ctx) => await ctx.dispose()));
		const firstRejected = results.find(
			(result): result is PromiseRejectedResult => result.status === 'rejected',
		);
		if (firstRejected) {
			throw ensureError(firstRejected.reason);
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

	async fetch(relativePath: string, options: DeploymentRequestOptions = {}): Promise<APIResponse> {
		const method = options.method ?? 'GET';
		const headers: Record<string, string> = {
			'browser-id': this.browserId,
			...options.headers,
		};
		const cookie = this.cookieHeader();
		const hasCookieHeader = Object.keys(headers).some((key) => key.toLowerCase() === 'cookie');
		if (cookie && !hasCookieHeader) {
			headers.cookie = cookie;
		}

		// Retry transient connection resets only on safe reads, never on state-changing requests.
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

	async createWorkflow(
		workflow: Record<string, unknown>,
	): Promise<{ id: string; versionId: string }> {
		const response = await this.fetch('rest/workflows', {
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

	async readWorkflow(workflowId: string): Promise<WorkflowSnapshot> {
		const response = await this.fetch(`rest/workflows/${workflowId}`);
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
		const response = await this.fetch('rest/credentials', {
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

	async readCredentialWithData(credentialId: string): Promise<CredentialSnapshot> {
		const response = await this.fetch(`rest/credentials/${credentialId}?includeData=true`);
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

	async activateWorkflow(workflowId: string, versionId: string): Promise<void> {
		let response = await this.fetch(`rest/workflows/${workflowId}/activate`, {
			method: 'POST',
			data: { versionId },
		});
		if (response.status() === 404 || response.status() === 405) {
			response = await this.fetch(`rest/workflows/${workflowId}`, {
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

	private async sendWebhookRequest(
		ctx: APIRequestContext,
		webhookPath: string,
		options: WebhookTriggerOptions = {},
	): Promise<APIResponse> {
		const method = options.method ?? 'GET';
		const retryNotFound = options.retryNotFound ?? true;
		const maxNotFoundRetries = retryNotFound ? (options.maxNotFoundRetries ?? 20) : 0;
		const retryDelayMs = options.retryDelayMs ?? 250;
		const retryDeadline =
			Date.now() + (options.retryTimeoutMs ?? Math.max(30_000, options.timeout ?? 0));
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
				return response;
			}
			await sleep(Math.min(retryDelayMs, remainingMs));
		}

		throw new Error(`No response received from ${targetPath}`);
	}

	async triggerWebhook(
		webhookPath: string,
		options: WebhookTriggerOptions = {},
	): Promise<APIResponse> {
		return await this.sendWebhookRequest(this.context, webhookPath, options);
	}

	async triggerWebhookAt(
		targetBaseUrl: string,
		webhookPath: string,
		options: WebhookTriggerOptions = {},
	): Promise<WebhookResponse> {
		const ctx = await this.contextForUrl(targetBaseUrl);
		const response = await this.sendWebhookRequest(ctx, webhookPath, options);
		const parsed = await parseJsonBody(response);
		return {
			status: response.status(),
			ok: response.ok(),
			body: parsed.body,
			text: parsed.text,
		};
	}

	/** Check `/healthz` and `/healthz/readiness`. */
	async checkHealth(): Promise<HealthCheckResult> {
		const healthRes = await this.fetch('healthz');
		const { body, text } = await parseJsonBody(healthRes);
		const readinessRes = await this.fetch('healthz/readiness');
		return {
			status: healthRes.status(),
			body,
			text,
			readinessStatus: readinessRes.status(),
		};
	}

	/** Read `/rest/settings` using the probe's current session cookies. */
	async readSettings(): Promise<SettingsResult> {
		const response = await this.fetch('rest/settings');
		const { body, text } = await parseJsonBody(response);
		return {
			status: response.status(),
			ok: response.ok(),
			data: response.ok() ? unwrapData(body) : {},
			text,
		};
	}

	/** Check readiness, complete owner setup if needed, and log in via REST API. */
	async signIn(options: SignInOptions = {}): Promise<SignInResult> {
		const readinessDeadline = Date.now() + (options.readinessTimeoutMs ?? this.readinessTimeoutMs);
		let ready = false;
		let lastReadinessStatus = 0;
		let lastReadinessBody = '';

		while (Date.now() < readinessDeadline) {
			try {
				const res = await this.fetch('healthz/readiness');
				lastReadinessStatus = res.status();
				lastReadinessBody = await res.text();
				if (res.ok()) {
					ready = true;
					break;
				}
			} catch (error) {
				lastReadinessStatus = 0;
				lastReadinessBody = error instanceof Error ? error.message : String(error);
			}
			await sleep(250);
		}
		if (!ready) {
			throw new Error(
				`Readiness check failed (${lastReadinessStatus}): ${lastReadinessBody.slice(0, 300)}`,
			);
		}

		const settingsRes = await this.fetch('rest/settings');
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
			const setupRes = await this.fetch('rest/owner/setup', {
				method: 'POST',
				data: {
					email: this.owner.email,
					firstName: this.owner.firstName,
					lastName: this.owner.lastName,
					password: this.owner.password,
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
		let loginRes = await this.fetch('rest/login', {
			method: 'POST',
			data: {
				emailOrLdapLoginId: this.owner.email,
				password: this.owner.password,
			},
		});
		if (!loginRes.ok()) {
			loginRes = await this.fetch('rest/login', {
				method: 'POST',
				data: {
					email: this.owner.email,
					password: this.owner.password,
				},
			});
		}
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

		// Authenticated /rest/settings exposes versionCli; unauthenticated responses omit it.
		const authSettingsRes = await this.fetch('rest/settings');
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

	async createEchoWebhookWorkflow(
		methodOrOptions: 'GET' | 'POST' | EchoWebhookOptions = 'GET',
	): Promise<EchoWebhookWorkflow> {
		const options =
			typeof methodOrOptions === 'string' ? { method: methodOrOptions } : methodOrOptions;
		const method = options.method ?? 'GET';
		const echoPrefix = options.echoPrefix ?? this.echoPrefix;
		const headerAuthCredential = options.headerAuthCredential;
		const suffix = nanoid(8).toLowerCase();
		const webhookPath = `${echoPrefix}-webhook-${suffix}`;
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
			name: `Probe Webhook (${suffix})`,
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
									value: `={{ '${echoPrefix}:' + $json.query.token }}`,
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

	/** Import and activate a workflow, trigger its production webhook, and verify the response. */
	async runWebhook(): Promise<WebhookRunResult> {
		const token = nanoid(10);
		const { workflowId, webhookPath } = await this.createEchoWebhookWorkflow();
		const expectedEcho = `${this.echoPrefix}:${token}`;

		const response = await this.triggerWebhook(webhookPath, { query: { token } });
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(`Webhook probe failed (${response.status()}): ${text.slice(0, 400)}`);
		}
		if (!isRecord(body) || body.echo !== expectedEcho) {
			throw new Error(
				`Webhook probe response mismatch. Expected echo="${expectedEcho}", got: ${text.slice(0, 400)}`,
			);
		}

		return { workflowId, webhookPath, token, responseBody: body };
	}

	/** Run a JavaScript Code node, and a Python Code node when `python: true`. */
	async runCodeNodes(options: RunCodeNodesOptions = {}): Promise<RunCodeNodesResult> {
		const js = await this.runCodeNode('javaScript');
		if (!options.python) {
			return { js };
		}
		const python = await this.runCodeNode('pythonNative');
		return { js, python };
	}

	private async runCodeNode(language: 'javaScript' | 'pythonNative'): Promise<CodeRunResult> {
		const token = nanoid(10);
		const webhookId = nanoid(12);
		const label = language === 'javaScript' ? 'js' : 'py';
		const webhookPath = `probe-code-${label}-${nanoid(8).toLowerCase()}`;

		const codeParameters =
			language === 'javaScript'
				? {
						mode: 'runOnceForAllItems',
						language: 'javaScript',
						jsCode:
							'const token = $input.first().json.query.token;\nreturn [{ json: { runtime: "js", echo: "js:" + token, result: 21 + 21 } }];',
					}
				: {
						mode: 'runOnceForAllItems',
						language: 'pythonNative',
						pythonCode:
							'token = _items[0]["json"]["query"]["token"]\nreturn [{"json": {"runtime": "python", "echo": f"py:{token}", "result": 6 * 7}}]',
					};

		const { id: workflowId, versionId } = await this.createWorkflow({
			name: `Deployment Probe Code ${label} (${token})`,
			active: false,
			nodes: [
				{
					id: 'webhook',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					position: [0, 0],
					webhookId,
					parameters: {
						httpMethod: 'GET',
						path: webhookPath,
						responseMode: 'lastNode',
						responseData: 'firstEntryJson',
						options: {},
					},
				},
				{
					id: 'code',
					name: 'Code',
					type: 'n8n-nodes-base.code',
					typeVersion: 2,
					position: [220, 0],
					parameters: codeParameters,
				},
			],
			connections: {
				Webhook: { main: [[{ node: 'Code', type: 'main', index: 0 }]] },
			},
			settings: { executionOrder: 'v1' },
		});

		await this.activateWorkflow(workflowId, versionId);

		const response = await this.triggerWebhook(webhookPath, { query: { token } });
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(
				`${language} Code node webhook failed (${response.status()}): ${text.slice(0, 400)}`,
			);
		}

		const expectedRuntime = language === 'javaScript' ? 'js' : 'python';
		const expectedEcho = `${label}:${token}`;
		if (
			!isRecord(body) ||
			body.runtime !== expectedRuntime ||
			body.echo !== expectedEcho ||
			body.result !== 42
		) {
			throw new Error(
				`${language} Code node returned unexpected payload. Expected runtime="${expectedRuntime}", echo="${expectedEcho}", result=42. Got: ${text.slice(0, 400)}`,
			);
		}

		return { workflowId, webhookPath, responseBody: body };
	}

	private async waitForSettledExecutions(
		workflowId: string,
		expectedCount: number,
		options: ReadExecutionOptions & { failOnNonSuccess?: boolean },
		caller: 'readExecution' | 'readSettledExecution' | 'readExecutions',
	): Promise<Array<{ executionId: string; status: string }>> {
		const timeoutMs = options.timeoutMs ?? 15_000;
		const pollIntervalMs = options.pollIntervalMs ?? 250;
		const deadline = Date.now() + timeoutMs;

		const params = new URLSearchParams({
			filter: JSON.stringify({ workflowId }),
			limit: String(Math.max(5, expectedCount + 2)),
		});

		let lastCompletedCount = 0;
		while (Date.now() < deadline) {
			const listRes = await this.fetch(`rest/executions?${params.toString()}`);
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

			const completed: Array<{ executionId: string; status: string }> = [];
			for (const entry of results) {
				if (!isRecord(entry)) continue;
				const status = typeof entry.status === 'string' ? entry.status : '';
				if (
					status === 'success' ||
					status === 'error' ||
					status === 'crashed' ||
					status === 'canceled'
				) {
					const executionId = toIdString(entry.id);
					if (executionId) {
						completed.push({ executionId, status });
					}
				}
			}

			if (options.failOnNonSuccess) {
				const failed = completed.find((entry) => entry.status !== 'success');
				if (failed) {
					throw new Error(
						`${caller}: execution ${failed.executionId} for workflow ${workflowId} finished with status "${failed.status}"`,
					);
				}
			}

			lastCompletedCount = completed.length;
			if (completed.length >= expectedCount) {
				return completed.slice(0, expectedCount);
			}

			await sleep(pollIntervalMs);
		}

		throw new Error(
			`${caller}: expected ${expectedCount} settled execution(s) for workflow ${workflowId} within ${timeoutMs}ms, found ${lastCompletedCount}`,
		);
	}

	private async fetchExecutionDetail(
		executionId: string,
		fallbackStatus: string,
		options: { allowMissingDetail: boolean },
	): Promise<{
		result: SettledExecutionResult & { workflowId: string };
		parseError: string | null;
	}> {
		const detailRes = await this.fetch(`rest/executions/${executionId}`);
		if (options.allowMissingDetail && detailRes.status() === 404) {
			return {
				result: {
					executionId,
					workflowId: '',
					status: fallbackStatus,
					finished: false,
					runData: {},
					error: null,
				},
				parseError: null,
			};
		}

		const { body: detailBody, text: detailText } = await parseJsonBody(detailRes);
		if (!detailRes.ok()) {
			throw new Error(
				`GET rest/executions/${executionId} failed (${detailRes.status()}): ${detailText.slice(0, 400)}`,
			);
		}

		const detail = unwrapData(detailBody);
		const finished = Boolean(detail.finished);
		const status = typeof detail.status === 'string' ? detail.status : fallbackStatus;

		let parsedData: unknown = null;
		let parseError: string | null = null;
		if (typeof detail.data === 'string') {
			if (detail.data.trim().length > 0) {
				try {
					parsedData = flatted.parse(detail.data);
				} catch (error: unknown) {
					parseError = error instanceof Error ? error.message : String(error);
				}
			}
		} else {
			parsedData = detail.data;
		}

		const resultData =
			isRecord(parsedData) && isRecord(parsedData.resultData) ? parsedData.resultData : null;
		const runData = resultData && isRecord(resultData.runData) ? resultData.runData : {};

		return {
			result: {
				executionId: toIdString(detail.id) || executionId,
				workflowId: toIdString(detail.workflowId),
				status,
				finished,
				runData,
				error: resultData?.error ?? null,
			},
			parseError,
		};
	}

	/** Read the latest settled execution (success or failure) for `workflowId` via REST API. */
	async readSettledExecution(
		workflowId: string,
		options: ReadExecutionOptions = {},
	): Promise<SettledExecutionResult> {
		const [{ executionId, status }] = await this.waitForSettledExecutions(
			workflowId,
			1,
			options,
			'readSettledExecution',
		);
		const { result } = await this.fetchExecutionDetail(executionId, status, {
			allowMissingDetail: status !== 'success',
		});
		return {
			executionId: result.executionId,
			status: result.status,
			finished: result.finished,
			runData: result.runData,
			error: result.error,
		};
	}

	/** Read the finished execution for `workflowId` back via REST API. */
	async readExecution(
		workflowId: string,
		options: ReadExecutionOptions = {},
	): Promise<ReadExecutionResult> {
		const [{ executionId, status }] = await this.waitForSettledExecutions(
			workflowId,
			1,
			options,
			'readExecution',
		);
		if (status !== 'success') {
			throw new Error(
				`readExecution: execution ${executionId} for workflow ${workflowId} finished with status "${status}"`,
			);
		}

		const { result: settled, parseError } = await this.fetchExecutionDetail(executionId, status, {
			allowMissingDetail: false,
		});
		if (!settled.finished || settled.status !== 'success') {
			throw new Error(
				`readExecution: execution ${settled.executionId} for workflow ${workflowId} is not a finished success (finished=${String(settled.finished)}, status=${settled.status})`,
			);
		}
		if (parseError) {
			throw new Error(
				`readExecution: failed to parse execution ${settled.executionId} data: ${parseError}`,
			);
		}
		if (Object.keys(settled.runData).length === 0) {
			throw new Error(`readExecution: execution ${settled.executionId} has no runData`);
		}

		return {
			executionId: settled.executionId,
			status: settled.status,
			finished: settled.finished,
			runData: settled.runData,
		};
	}

	/** Wait for `expectedCount` successful executions for `workflowId` and read their details. */
	async readExecutions(
		workflowId: string,
		expectedCount = 1,
		timeoutMs = 30_000,
	): Promise<ReadExecutionResult[]> {
		const settled = await this.waitForSettledExecutions(
			workflowId,
			expectedCount,
			{ timeoutMs, failOnNonSuccess: true },
			'readExecutions',
		);

		const summaries: ReadExecutionResult[] = [];
		for (const { executionId, status } of settled) {
			const { result, parseError } = await this.fetchExecutionDetail(executionId, status, {
				allowMissingDetail: false,
			});
			if (parseError) {
				throw new Error(
					`readExecutions: failed to parse execution ${executionId} data: ${parseError}`,
				);
			}
			summaries.push({
				executionId: result.executionId,
				status: result.status,
				finished: result.finished,
				runData: result.runData,
			});
		}

		return summaries;
	}

	async readExecutionById(executionId: string): Promise<ExecutionDetail> {
		const { result, parseError } = await this.fetchExecutionDetail(executionId, '', {
			allowMissingDetail: false,
		});
		if (parseError) {
			throw new Error(
				`readExecutionById: failed to parse execution ${executionId} data: ${parseError}`,
			);
		}
		return {
			executionId: result.executionId,
			workflowId: result.workflowId,
			status: result.status,
			finished: result.finished,
			runData: result.runData,
		};
	}

	async createBinaryRoundTripWorkflow(): Promise<BinaryRoundTripWorkflow> {
		const token = nanoid(10);
		const payload = `${this.echoPrefix}-binary-${token}`;
		const expectedExtracted = `${payload}:written`;
		const webhookId = nanoid(12);
		const webhookPath = `${this.echoPrefix}-binary-${nanoid(8).toLowerCase()}`;

		const { id: workflowId, versionId } = await this.createWorkflow({
			name: `Probe Binary (${token})`,
			active: false,
			nodes: [
				{
					id: 'webhook',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					position: [0, 0],
					webhookId,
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

	/** Write binary data in one node and read it in a later node. */
	async roundTripBinary(): Promise<BinaryRoundTripResult> {
		const { workflowId, webhookPath, payload, expectedExtracted } =
			await this.createBinaryRoundTripWorkflow();

		const response = await this.triggerWebhook(webhookPath, {
			method: 'POST',
			headers: { 'content-type': 'application/octet-stream' },
			data: Buffer.from(payload),
		});
		const { body, text } = await parseJsonBody(response);
		if (!response.ok()) {
			throw new Error(`Binary probe webhook failed (${response.status()}): ${text.slice(0, 400)}`);
		}
		if (!isRecord(body) || body.extracted !== expectedExtracted) {
			throw new Error(
				`Binary round-trip mismatch. Expected extracted="${expectedExtracted}", got: ${text.slice(0, 400)}`,
			);
		}

		return {
			workflowId,
			webhookPath,
			payload,
			extracted: expectedExtracted,
		};
	}

	async downloadBinaryData(binaryDataId: string): Promise<string> {
		const params = new URLSearchParams({ id: binaryDataId, action: 'download' });
		const response = await this.fetch(`rest/binary-data?${params.toString()}`);
		const text = await response.text();
		if (!response.ok()) {
			throw new Error(
				`GET rest/binary-data failed (${response.status()}) for id "${binaryDataId}": ${text.slice(0, 400)}`,
			);
		}
		return text;
	}

	async waitForClusterInstances(
		predicate: (info: ClusterInfoResponse) => boolean,
		timeoutMs = 60_000,
	): Promise<ClusterInfoResponse> {
		const deadline = Date.now() + timeoutMs;
		let lastInfo: ClusterInfoResponse | undefined;

		while (Date.now() < deadline) {
			const response = await this.fetch('rest/instance-registry');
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
}

export function inspectContainerImage(containerId: string): ContainerImageInfo {
	const rawContainer = execFileSync('docker', ['inspect', containerId], { encoding: 'utf8' });
	const containerList: unknown = JSON.parse(rawContainer);
	const containerEntry = Array.isArray(containerList) ? containerList[0] : null;
	if (!isRecord(containerEntry)) {
		throw new Error(`docker inspect returned no container entry for ${containerId}`);
	}

	const config = isRecord(containerEntry.Config) ? containerEntry.Config : {};
	const containerImage = typeof config.Image === 'string' ? config.Image : '';
	const imageId = typeof containerEntry.Image === 'string' ? containerEntry.Image : '';
	const user = typeof config.User === 'string' ? config.User : '';
	const labels: Record<string, string> = {};
	if (isRecord(config.Labels)) {
		for (const [key, value] of Object.entries(config.Labels)) {
			if (typeof value === 'string') labels[key] = value;
		}
	}

	const rawImage = execFileSync('docker', ['image', 'inspect', imageId], { encoding: 'utf8' });
	const imageList: unknown = JSON.parse(rawImage);
	const imageEntry = Array.isArray(imageList) ? imageList[0] : null;
	const architecture =
		isRecord(imageEntry) && typeof imageEntry.Architecture === 'string'
			? normalizeArch(imageEntry.Architecture)
			: '';
	const repoDigests =
		isRecord(imageEntry) && Array.isArray(imageEntry.RepoDigests)
			? imageEntry.RepoDigests.filter((entry): entry is string => typeof entry === 'string')
			: [];
	const repoTags =
		isRecord(imageEntry) && Array.isArray(imageEntry.RepoTags)
			? imageEntry.RepoTags.filter((entry): entry is string => typeof entry === 'string')
			: [];

	return { containerImage, imageId, architecture, user, labels, repoDigests, repoTags };
}

export function assertContainerImage(
	containerId: string,
	expectedImage: string,
	role: string,
	expectedArch = getExpectedArch(),
): ContainerImageInfo {
	const info = inspectContainerImage(containerId);
	expect(info.containerImage, `Expected ${role} container to boot image "${expectedImage}"`).toBe(
		expectedImage,
	);

	if (expectedImage.includes('@sha256:')) {
		expect(
			info.repoDigests,
			`Expected ${role} image digests to include pinned ref "${expectedImage}"`,
		).toContain(expectedImage);
	}

	const normalizedExpectedArch = normalizeArch(expectedArch);
	expect(
		info.architecture,
		`Expected ${role} container image "${info.containerImage}" to have architecture "${normalizedExpectedArch}", got "${info.architecture}"`,
	).toBe(normalizedExpectedArch);

	return info;
}

export function assertStandardRunner(stack: N8NStack): ContainerImageInfo {
	const runner = stack.serviceResults.taskRunner?.container;
	expect(runner, 'Expected an external task-runner container in the stack').toBeDefined();

	const expectedImage = TEST_CONTAINER_IMAGES.taskRunner;
	const info = assertContainerImage(runner!.getId(), expectedImage, 'task-runner');

	expect(
		info.labels['org.opencontainers.image.title'],
		`Expected standard runner image label "${STANDARD_RUNNER_TITLE}", got "${info.labels['org.opencontainers.image.title'] ?? ''}" (image: ${info.containerImage})`,
	).toBe(STANDARD_RUNNER_TITLE);

	expect(
		info.user,
		`Expected standard runner user "${STANDARD_RUNNER_USER}", got "${info.user}"`,
	).toBe(STANDARD_RUNNER_USER);

	return info;
}

export function assertDistrolessRunner(stack: N8NStack): ContainerImageInfo {
	const runner = stack.serviceResults.taskRunner?.container;
	expect(runner, 'Expected an external task-runner container in the stack').toBeDefined();

	const expectedImage = TEST_CONTAINER_IMAGES.taskRunner;
	const info = assertContainerImage(runner!.getId(), expectedImage, 'task-runner');

	expect(
		info.labels['org.opencontainers.image.title'],
		`Expected distroless runner image label "${DISTROLESS_RUNNER_TITLE}", got "${info.labels['org.opencontainers.image.title'] ?? ''}" (image: ${info.containerImage})`,
	).toBe(DISTROLESS_RUNNER_TITLE);

	expect(
		info.user,
		`Expected distroless runner nonroot user "${DISTROLESS_RUNNER_USER}", got "${info.user}"`,
	).toBe(DISTROLESS_RUNNER_USER);

	return info;
}

export function assertN8nImage(
	stack: N8NStack,
	expectedImage = TEST_CONTAINER_IMAGES.n8n,
): ContainerImageInfo {
	const n8n = stack.findContainers(/-n8n(-main-1)?$/)[0];
	expect(n8n, 'Expected a main n8n container in the stack').toBeDefined();
	return assertContainerImage(n8n.getId(), expectedImage, 'n8n');
}

export async function assertPointerCompression(
	stack: N8NStack,
	expectedImage = TEST_CONTAINER_IMAGES.n8n,
): Promise<void> {
	const n8n = stack.findContainers(/-n8n(-main-1)?$/)[0];
	expect(n8n, 'Expected a main n8n container in the stack').toBeDefined();

	assertContainerImage(n8n.getId(), expectedImage, 'n8n');

	const result = await n8n.exec([
		'node',
		'-e',
		'process.stdout.write(String(Boolean(process.config.variables.v8_enable_pointer_compression)))',
	]);
	expect(result.exitCode, `Node pointer-compression check failed: ${result.output}`).toBe(0);
	expect(
		result.output.trim(),
		`Expected ${expectedImage} to run with V8 pointer compression enabled`,
	).toBe('true');
}

async function readContainerLogs(container: N8NStack['containers'][number]): Promise<string> {
	try {
		const stream = await container.logs();
		const chunks: Buffer[] = [];
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				stream.destroy();
				resolve();
			}, 1500);
			stream.on('data', (chunk: Buffer | string) => {
				chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
			});
			stream.on('end', () => {
				clearTimeout(timer);
				resolve();
			});
			stream.on('error', () => {
				clearTimeout(timer);
				resolve();
			});
		});
		return Buffer.concat(chunks).toString('utf8');
	} catch {
		return '';
	}
}

async function attachFailureLogs(stack: N8NStack | undefined, error: unknown): Promise<void> {
	const testInfo = test.info();

	if (error instanceof N8NStartupError) {
		for (const [name, logs] of Object.entries(error.diagnostics.logs)) {
			if (!logs) continue;
			await testInfo.attach(`${name}-startup.log`, {
				body: logs,
				contentType: 'text/plain',
			});
		}
	}

	if (!stack) return;

	for (const container of stack.containers) {
		const logs = await readContainerLogs(container);
		if (!logs) continue;
		const cleanName = container.getName().replace(/^\//, '');
		await testInfo.attach(`${cleanName}.log`, {
			body: logs,
			contentType: 'text/plain',
		});
	}
}

/**
 * Runs one deployment compatibility cell with the shared Naming Contract:
 * annotations (`channel`, `arch`, `n8n-image`, `runners-image`, `n8n-version`),
 * four standard `test.step` blocks (`Start stack`, `Sign in`, `Run probe`,
 * `Check setting`), failure log attachments, and guaranteed stack teardown.
 */
export async function runDeploymentCell<TProbeOutput = unknown>(
	options: DeploymentCellOptions<TProbeOutput>,
): Promise<void> {
	const testInfo = test.info();
	const channel = process.env.DEPLOYMENT_CHANNEL ?? 'local';
	const arch = getExpectedArch();
	const n8nImage = options.stack?.image ?? TEST_CONTAINER_IMAGES.n8n;
	const runnersImage =
		options.stack?.env?.N8N_RUNNERS_MODE === 'internal'
			? 'internal'
			: TEST_CONTAINER_IMAGES.taskRunner;

	testInfo.annotations.push(
		{ type: 'channel', description: channel },
		{ type: 'arch', description: arch },
		{ type: 'n8n-image', description: n8nImage },
		{ type: 'runners-image', description: runnersImage },
	);

	let stack: N8NStack | undefined;
	let probe: DeploymentProbe | undefined;
	let cleanupError: Error | undefined;

	try {
		await test.step('Start stack', async () => {
			stack = await createN8NStack(options.stack);
			probe = await DeploymentProbe.create(resolveReachableBaseUrl(stack));
		});

		if (!stack || !probe) {
			throw new Error('Deployment cell stack failed to initialize');
		}
		const activeStack = stack;
		const activeProbe = probe;

		let version = 'unknown';
		await test.step('Sign in', async () => {
			const signInResult = await activeProbe.signIn();
			version = signInResult.version;
			testInfo.annotations.push({ type: 'n8n-version', description: version });
		});

		const ctx: DeploymentCellContext = { stack: activeStack, probe: activeProbe, version };
		let probeOutput!: TProbeOutput;
		await test.step('Run probe', async () => {
			probeOutput = await options.probe(ctx);
		});

		await test.step('Check setting', async () => {
			await options.check({ ...ctx, probeOutput });
		});
	} catch (error) {
		await attachFailureLogs(stack, error);
		throw error;
	} finally {
		if (stack && options.cleanup) {
			try {
				await options.cleanup(stack);
			} catch (error) {
				cleanupError = ensureError(error);
			}
		}
		await probe?.dispose().catch(() => undefined);
		await stack?.stop().catch(() => undefined);
	}

	if (cleanupError !== undefined) {
		throw cleanupError;
	}
}
