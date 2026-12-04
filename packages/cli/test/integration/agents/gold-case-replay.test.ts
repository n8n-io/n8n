import type { AgentJsonConfig } from '@n8n/api-types';
import { testModules } from '@n8n/backend-test-utils';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { AgentUserContext, AgentUserReply } from '@n8n/instance-ai/simulated-user';
import { jsonParse } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { GoldCaseConversationRunner } from '@/modules/agent-evals/gold-case/gold-case-conversation.service';
import { GOLD_CASE_REPLAY_SOURCE } from '@/modules/agent-evals/gold-case/preview-turn-executor';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';
import { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import { createAgent } from '../shared/db/agents';
import { saveCredential } from '../shared/db/credentials';
import { createOwner } from '../shared/db/users';
import { initCredentialsTypes, setupTestServer } from '../shared/utils';

/**
 * The replay runs the real runner, the real agent runtime and a real database. Two things are
 * scripted: the model replies (a fake `fetch` that speaks the OpenAI Responses stream) and the
 * simulated user (its own tests cover its prompts). A mocked service cannot show a problem between
 * turns, such as the thread gate that refuses a second turn. This test can.
 */

const modelRequests: Array<{ model?: string; input: unknown }> = [];
const modelReplies: string[] = [];

let sequenceNumber = 0;

function sse(event: string, data: Record<string, unknown>): string {
	const payload = { type: event, ...data, sequence_number: sequenceNumber++ };
	return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function streamedReply(text: string): Response {
	sequenceNumber = 0;
	const item = {
		id: 'msg_scripted',
		type: 'message',
		status: 'completed',
		role: 'assistant',
		content: [{ type: 'output_text', annotations: [], logprobs: [], text }],
	};
	const response = {
		id: 'resp_scripted',
		object: 'response',
		created_at: 1,
		status: 'completed',
		model: 'gpt-4o-mini',
		output: [item],
		usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
	};
	const body = [
		sse('response.created', { response: { ...response, status: 'in_progress', output: [] } }),
		sse('response.output_item.added', {
			output_index: 0,
			item: { ...item, status: 'in_progress', content: [] },
		}),
		sse('response.content_part.added', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			part: { type: 'output_text', annotations: [], logprobs: [], text: '' },
		}),
		sse('response.output_text.delta', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			delta: text,
			logprobs: [],
		}),
		sse('response.output_text.done', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			text,
			logprobs: [],
		}),
		sse('response.content_part.done', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			part: item.content[0],
		}),
		sse('response.output_item.done', { output_index: 0, item }),
		sse('response.completed', { response }),
	].join('');
	return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** A plain reply for the calls that do not stream, such as a thread title. */
function plainReply(text: string): Response {
	return Response.json({
		id: 'resp_plain',
		object: 'response',
		status: 'completed',
		model: 'gpt-4o-mini',
		output: [
			{
				id: 'msg_plain',
				type: 'message',
				status: 'completed',
				role: 'assistant',
				content: [{ type: 'output_text', annotations: [], text }],
			},
		],
		usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
	});
}

vi.mock('@/utils/ai-proxy-fetch', async (importOriginal) => {
	const original = await importOriginal<typeof import('@/utils/ai-proxy-fetch')>();
	return {
		...original,
		createAiProxyFetch: () => async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = jsonParse<{ stream?: boolean; model?: string; input?: unknown }>(
				typeof init?.body === 'string' ? init.body : '{}',
			);
			if (!body.stream) return plainReply('Scripted title');
			modelRequests.push({ model: body.model, input: body.input });
			const text = modelReplies.shift();
			if (text === undefined) throw new Error('The model was called more often than scripted');
			return streamedReply(text);
		},
	};
});

const userContexts: AgentUserContext[] = [];
const userReplies: AgentUserReply[] = [];

vi.mock('@n8n/instance-ai/simulated-user', async (importOriginal) => {
	const original = await importOriginal<typeof import('@n8n/instance-ai/simulated-user')>();
	return {
		...original,
		createAgentUserProxy: () => ({
			nextMessage: async (context: AgentUserContext): Promise<AgentUserReply> => {
				userContexts.push(context);
				const reply = userReplies.shift();
				if (!reply) throw new Error('The simulated user was asked more often than scripted');
				return reply;
			},
		}),
	};
});

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

setupTestServer({ endpointGroups: ['ai'] });

describe('gold case replay on the real agent runtime', () => {
	beforeAll(async () => {
		await initCredentialsTypes();
	});

	beforeEach(() => {
		modelRequests.length = 0;
		modelReplies.length = 0;
		userContexts.length = 0;
		userReplies.length = 0;
	});

	async function createDraftAgent() {
		const owner = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const credential = await saveCredential(
			{ name: 'OpenAI', type: 'openAiApi', data: { apiKey: 'sk-test-scripted' } },
			{ project, role: 'credential:owner' },
		);
		const schema: AgentJsonConfig = {
			name: 'Replay test agent',
			model: 'openai/gpt-4o-mini',
			credential: credential.id,
			instructions: 'Answer the user in one short sentence.',
			memory: { enabled: true, storage: 'n8n' },
		};
		const agent = await createAgent({
			id: randomUUID(),
			name: schema.name,
			projectId: project.id,
			schema: storedAgentConfig(schema),
			versionId: randomUUID(),
		});
		return { owner, project, agent, credential };
	}

	it('runs two turns in one session and hands the session to the goal check', async () => {
		const { owner, project, agent } = await createDraftAgent();
		modelReplies.push('You have two open tasks.', 'The tasks are: write docs and fix tests.');
		userReplies.push({ kind: 'message', message: 'Which tasks are those?' }, { kind: 'done' });

		const result = await Container.get(GoldCaseConversationRunner).run(
			{ goal: 'Learn which tasks are open.', userMessages: ['How many tasks are open?'] },
			{ agentId: agent.id, projectId: project.id, user: owner },
		);

		expect({
			stopReason: result.stopReason,
			error: result.error,
			turns: result.turns.length,
		}).toEqual({ stopReason: 'goal_reached', error: undefined, turns: 2 });
		expect(result.turns.map((turn) => turn.userMessage)).toEqual([
			'How many tasks are open?',
			'Which tasks are those?',
		]);
		expect(result.turns.map((turn) => turn.response)).toEqual([
			'You have two open tasks.',
			'The tasks are: write docs and fix tests.',
		]);

		// Turn 2 reached the model with the history of turn 1: both turns share one session.
		expect(modelRequests).toHaveLength(2);
		const secondInput = JSON.stringify(modelRequests[1].input);
		expect(secondInput).toContain('How many tasks are open?');
		expect(secondInput).toContain('You have two open tasks.');
		expect(secondInput).toContain('Which tasks are those?');

		// The simulated user saw the first reply before it wrote message 2.
		expect(JSON.stringify(userContexts[0].transcript)).toContain('You have two open tasks.');
		expect(userContexts[0].guidance).toEqual(['How many tasks are open?']);

		// The executions carry the replay source, and the thread can be read for the goal check.
		const execution = await Container.get(AgentExecutionRepository).findLatestByThreadId(
			result.sessionId,
		);
		expect(execution?.source).toBe(GOLD_CASE_REPLAY_SOURCE);
		expect(result.session).not.toBeNull();
		expect(JSON.stringify(result.session)).toContain('The tasks are: write docs and fix tests.');
	}, 180_000);

	it('runs the agent on the model override and leaves the saved agent unchanged', async () => {
		const { owner, project, agent, credential } = await createDraftAgent();
		modelReplies.push('You have two open tasks.');
		userReplies.push({ kind: 'done' });

		const result = await Container.get(GoldCaseConversationRunner).run(
			{ goal: 'Learn which tasks are open.', userMessages: ['How many tasks are open?'] },
			{ agentId: agent.id, projectId: project.id, user: owner },
			{ modelOverride: { model: 'openai/gpt-4o', credential: credential.id } },
		);

		expect(result.error).toBeUndefined();
		expect(modelRequests).toHaveLength(1);
		expect(modelRequests[0].model).toBe('gpt-4o');
		const saved = await Container.get(AgentRepository).findOneByOrFail({ id: agent.id });
		expect(saved.schema).toMatchObject({ model: 'openai/gpt-4o-mini' });
	}, 180_000);
});
