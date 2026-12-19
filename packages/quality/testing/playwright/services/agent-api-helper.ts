import type {
	AgentBackgroundJobsResponse,
	AgentChatMessageDto,
	AgentChatMessagesResponse,
	AgentChatQueueResponse,
	AgentConfigResponse,
	AgentJsonConfig,
	AgentSseEvent,
} from '@n8n/api-types';

import type { ApiHelpers } from './api-helper';
import { N8N_AUTH_COOKIE } from '../config/constants';
import { TestError } from '../Types';

export class AgentApiHelper {
	constructor(private readonly api: ApiHelpers) {}

	/**
	 * Create an agent. Pass a full schema for a runnable agent, or only a
	 * name for an empty agent that has no config yet.
	 */
	async create(projectId: string, schema: AgentJsonConfig | string): Promise<{ id: string }> {
		const data = typeof schema === 'string' ? { name: schema } : { name: schema.name, schema };
		const response = await this.api.request.post(`/rest/projects/${projectId}/agents/v2`, {
			data,
		});
		if (!response.ok()) throw new TestError(`Failed to create agent: ${await response.text()}`);
		return (await response.json()).data;
	}

	async getConfig(projectId: string, agentId: string): Promise<AgentConfigResponse> {
		const response = await this.api.request.get(
			`/rest/projects/${projectId}/agents/v2/${agentId}/config`,
		);
		if (!response.ok())
			throw new TestError(`Failed to read agent config: ${await response.text()}`);
		return (await response.json()).data;
	}

	async updateConfig(
		projectId: string,
		agentId: string,
		config: AgentJsonConfig,
		baseConfigHash: string,
	): Promise<void> {
		const response = await this.api.request.put(
			`/rest/projects/${projectId}/agents/v2/${agentId}/config`,
			{ data: { config, baseConfigHash } },
		);
		if (!response.ok())
			throw new TestError(`Failed to save agent config: ${await response.text()}`);
	}

	async publish(projectId: string, agentId: string): Promise<void> {
		const response = await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/publish`,
			{ data: {} },
		);
		if (!response.ok()) throw new TestError(`Failed to publish agent: ${await response.text()}`);
	}

	async n8nChat(projectId: string, agentId: string, message: string): Promise<string> {
		const response = await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/n8n-chat`,
			{ data: { message } },
		);
		if (!response.ok()) throw new TestError(`Failed to run n8n chat: ${await response.text()}`);
		return await response.text();
	}

	/**
	 * Fetch the current write lock for an agent. Returns null when no
	 * lock is held.
	 */
	async getWriteLock(
		projectId: string,
		agentId: string,
	): Promise<{ userId: string; clientId: string } | null> {
		const response = await this.api.request.get(
			`/rest/projects/${projectId}/agents/v2/${agentId}/collaboration/write-lock`,
		);
		if (!response.ok()) {
			throw new TestError(`Failed to fetch agent write lock: ${await response.text()}`);
		}
		// The REST layer wraps the body as { data: ... }, including
		// { data: null } when no lock is held.
		const result = await response.json();
		return result && 'data' in result ? result.data : result;
	}

	async delete(projectId: string, agentId: string): Promise<void> {
		// The delete route accepts only an archived agent.
		const archived = await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/archive`,
		);
		if (!archived.ok()) {
			const body = await archived.text();
			// A cleanup retry can find the agent archived already.
			const alreadyArchived = archived.status() === 400 && body.includes('already archived');
			if (!alreadyArchived) throw new TestError(`Failed to archive agent: ${body}`);
		}
		const response = await this.api.request.delete(
			`/rest/projects/${projectId}/agents/v2/${agentId}`,
		);
		if (!response.ok()) throw new TestError(`Failed to delete agent: ${await response.text()}`);
	}

	async history(
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<AgentChatMessagesResponse> {
		const response = await this.api.request.get(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/messages`,
		);
		if (!response.ok()) throw new TestError(`Failed to read chat: ${await response.text()}`);
		return (await response.json()).data;
	}

	async backgroundTasks(
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<AgentBackgroundJobsResponse> {
		const response = await this.api.request.get(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/background-tasks`,
		);
		if (!response.ok())
			throw new TestError(`Failed to read background tasks: ${await response.text()}`);
		return (await response.json()).data;
	}

	async stopBackgroundTasks(
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<AgentBackgroundJobsResponse> {
		const response = await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/background-tasks/stop`,
		);
		if (!response.ok())
			throw new TestError(`Failed to stop background tasks: ${await response.text()}`);
		return (await response.json()).data;
	}

	async queuedMessages(
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<AgentChatQueueResponse> {
		const response = await this.api.request.get(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/queue`,
		);
		if (!response.ok())
			throw new TestError(`Failed to read queued messages: ${await response.text()}`);
		return (await response.json()).data;
	}

	async removeQueuedMessage(
		projectId: string,
		agentId: string,
		threadId: string,
		queueId: string,
	): Promise<void> {
		const response = await this.api.request.delete(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/queue/${queueId}`,
		);
		if (!response.ok())
			throw new TestError(`Failed to remove queued message: ${await response.text()}`);
	}

	async reorderQueuedMessage(
		projectId: string,
		agentId: string,
		threadId: string,
		queueId: string,
		targetQueueId: string,
		expectedQueueIds: string[],
	) {
		return await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/queue/${queueId}/reorder`,
			{ data: { targetQueueId, expectedQueueIds } },
		);
	}

	async steerQueuedMessage(
		projectId: string,
		agentId: string,
		threadId: string,
		queueId: string,
		executionId: string,
	): Promise<void> {
		const response = await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/queue/${queueId}/steer`,
			{ data: { executionId } },
		);
		if (!response.ok()) throw new TestError(`Failed to steer message: ${await response.text()}`);
	}

	async executions(
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<Array<{ id: string; status: string; userMessage: string | null }>> {
		const response = await this.api.request.get(
			`/rest/projects/${projectId}/agents/v2/${agentId}/threads/${threadId}`,
		);
		if (!response.ok()) throw new TestError(`Failed to read executions: ${await response.text()}`);
		return (await response.json()).data.executions;
	}

	async stop(
		projectId: string,
		agentId: string,
		threadId: string,
		executionId: string,
	): Promise<{ cancelRequested: boolean }> {
		const response = await this.api.request.delete(
			`/rest/projects/${projectId}/agents/v2/${agentId}/chat/${threadId}/executions/${executionId}`,
		);
		if (!response.ok()) throw new TestError(`Failed to stop chat: ${await response.text()}`);
		return (await response.json()).data;
	}

	/** Connect an integration to the agent, e.g. the Responses API webhook channel. */
	async connectIntegration(
		projectId: string,
		agentId: string,
		integration: { type: string; credentialId: string; settings?: Record<string, unknown> },
	): Promise<void> {
		const response = await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/integrations/connect`,
			{ data: integration },
		);
		if (!response.ok())
			throw new TestError(`Failed to connect integration: ${await response.text()}`);
	}

	async createTask(
		projectId: string,
		agentId: string,
		task: { name: string; objective: string; cronExpression: string; timezone?: string },
	): Promise<{ id: string }> {
		const response = await this.api.request.post(
			`/rest/projects/${projectId}/agents/v2/${agentId}/tasks`,
			{ data: { ...task, enabled: true } },
		);
		if (!response.ok()) throw new TestError(`Failed to create task: ${await response.text()}`);
		return (await response.json()).data;
	}

	/**
	 * Send one input to the Responses API webhook channel of an agent. Returns
	 * the status and the raw body, so that a test can assert on a refusal too.
	 */
	async responses(agentId: string, input: string): Promise<{ status: number; body: string }> {
		const response = await this.api.request.post(`/agent-webhook/${agentId}/responses`, {
			data: { input },
		});
		return { status: response.status(), body: await response.text() };
	}

	/** Fetch exposes SSE before the response ends. Playwright buffers the response. */
	async openChat(
		baseUrl: string,
		projectId: string,
		agentId: string,
		payload: AgentChatMessageDto,
	) {
		return await this.openStream(
			`${baseUrl}/rest/projects/${projectId}/agents/v2/${agentId}/chat`,
			payload,
		);
	}

	/** Answer a suspended tool call in the agent chat, e.g. approve a tool. */
	async openResume(
		baseUrl: string,
		projectId: string,
		agentId: string,
		payload: { runId: string; toolCallId: string; resumeData: unknown },
	) {
		return await this.openStream(
			`${baseUrl}/rest/projects/${projectId}/agents/v2/${agentId}/chat/resume`,
			payload,
		);
	}

	private async openStream(url: string, payload: object) {
		const { cookies } = await this.api.request.storageState();
		const cookie = cookies.find((entry) => entry.name === N8N_AUTH_COOKIE);
		if (!cookie) throw new TestError('Missing authentication cookie');
		const controller = new AbortController();
		const response = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Cookie: `${cookie.name}=${cookie.value}` },
			body: JSON.stringify(payload),
			signal: AbortSignal.any([controller.signal, AbortSignal.timeout(360_000)]),
		});
		if (!response.ok || !response.body)
			throw new TestError(`Chat returned HTTP ${response.status}: ${await response.text()}`);
		const events: AgentSseEvent[] = [];
		const done = this.readEvents(response.body, events).catch((error: unknown) => {
			if (!controller.signal.aborted) return String(error);
			return undefined;
		});
		return { events, done, disconnect: () => controller.abort() };
	}

	private async readEvents(
		body: ReadableStream<Uint8Array>,
		events: AgentSseEvent[],
	): Promise<void> {
		const reader = body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) return;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';
				for (const line of lines) {
					if (!line.startsWith('data: ')) continue;
					const event: AgentSseEvent = JSON.parse(line.slice(6));
					events.push(event);
				}
			}
		} finally {
			reader.releaseLock();
		}
	}
}
