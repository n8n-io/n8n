import { poll } from './poll';

const REQUEST_TIMEOUT_MS = 30_000;

import { until } from './process';

const OWNER = { email: 'owner@example.com', password: 'SuperSecret123' };

interface WebhookResponse {
	status: number;
	body: string;
}

/** REST and webhook calls against the stack's main instance or load balancer. */
export class N8nClient {
	private cookie = '';

	constructor(readonly baseUrl: string) {}

	async request(
		method: string,
		path: string,
		payload?: unknown,
	): Promise<{ status: number; body: unknown }> {
		const headers: Record<string, string> = { 'browser-id': 'fault-harness' };
		if (this.cookie) headers.cookie = this.cookie;
		if (payload !== undefined) headers['content-type'] = 'application/json';
		const res = await fetch(`${this.baseUrl}${path}`, {
			method,
			headers,
			body: payload === undefined ? undefined : JSON.stringify(payload),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		const setCookie = res.headers.get('set-cookie');
		if (setCookie) this.cookie = setCookie.split(';')[0];
		const text = await res.text();
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			body = text;
		}
		return { status: res.status, body };
	}

	async signIn(): Promise<void> {
		await this.request('POST', '/rest/owner/setup', {
			...OWNER,
			firstName: 'Harness',
			lastName: 'Owner',
		});
		const res = await this.request('POST', '/rest/login', {
			emailOrLdapLoginId: OWNER.email,
			password: OWNER.password,
		});
		if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
	}

	/** Creates and activates a workflow and returns its id; with `activate: 'try'`, an activation the version refuses is ignored. */
	async createWorkflow(
		workflow: Record<string, unknown>,
		options: { activate?: 'try' } = {},
	): Promise<string> {
		const created = await this.request('POST', '/rest/workflows', workflow);
		if (created.status !== 200) throw new Error(`create workflow: ${JSON.stringify(created.body)}`);
		const { id, versionId } = (created.body as { data: { id: string; versionId: string } }).data;
		let res = await this.request('POST', `/rest/workflows/${id}/activate`, { versionId });
		if (res.status === 404 || res.status === 405) {
			res = await this.request('PATCH', `/rest/workflows/${id}`, { active: true, versionId });
		}
		if (res.status !== 200 && options.activate !== 'try') {
			throw new Error(`activate workflow: ${JSON.stringify(res.body)}`);
		}
		return id;
	}

	/** Creates a credential and returns its id. */
	async createCredential(name: string, type: string, data: Record<string, unknown>) {
		const res = await this.request('POST', '/rest/credentials', { name, type, data });
		if (res.status !== 200) throw new Error(`create credential: ${JSON.stringify(res.body)}`);
		return (res.body as { data: { id: string } }).data.id;
	}

	/** Calls a production webhook; retries while the webhook is not registered yet, since activation can finish after its response. */
	async webhook(path: string, payload: unknown = {}): Promise<WebhookResponse> {
		const post = async (): Promise<WebhookResponse> => {
			const res = await fetch(`${this.baseUrl}/webhook/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
			const body = await res.text();
			return { status: res.status, body };
		};
		const isRegistered = (res: WebhookResponse): boolean =>
			res.status !== 404 || !res.body.includes('is not registered');
		return await poll(post, isRegistered, 15_000);
	}

	/** Waits until a production webhook path is registered, without starting the workflow. */
	async waitForWebhook(path: string, timeoutMs = 15_000) {
		await until(
			`webhook ${path} registered`,
			async () => {
				const res = await fetch(`${this.baseUrl}/webhook/${path}`, {
					method: 'OPTIONS',
					headers: { origin: this.baseUrl, 'access-control-request-method': 'POST' },
				});
				return !(await res.text()).includes('is not registered');
			},
			timeoutMs,
			250,
		);
	}

	/** Fires a webhook without waiting; `result` settles with the response or the abort. */
	webhookInBackground(path: string, payload: unknown = {}) {
		const controller = new AbortController();
		const startedAt = Date.now();
		const result = fetch(`${this.baseUrl}/webhook/${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
			signal: controller.signal,
		})
			.then(async (res) => ({
				status: res.status,
				body: await res.text(),
				ms: Date.now() - startedAt,
			}))
			.catch((error: Error) => ({ status: 0, body: error.message, ms: Date.now() - startedAt }));
		return { result, abort: () => controller.abort() };
	}
}
