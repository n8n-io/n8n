import { testModules } from '@n8n/backend-test-utils';
import { principalFromUser } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { z } from 'zod';

import { agentActions } from '..';
import { Catalog } from '../../../catalog';
import { McpServerApiKeyService } from '../../../mcp-api-key.service';
import { McpSettingsService } from '../../../mcp.settings.service';
import type { Call } from '../../../operation';
import { publicActions } from '../../../public-actions';

import { saveCredential } from '@test-integration/db/credentials';
import { createMember } from '@test-integration/db/users';
import { initCredentialsTypes, setupTestServer } from '@test-integration/utils';

// Keep the provider SDK and the agent runtime. Only replace the model transport.
vi.mock('@/utils/ai-proxy-fetch', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/utils/ai-proxy-fetch')>()),
	createAiProxyFetch: () => async (url: string | URL, init?: RequestInit) => {
		if (String(url).includes('models.dev')) return Response.json({});
		if (!String(url).endsWith('/responses')) return new Response(null, { status: 404 });
		const body = typeof init?.body === 'string' ? init.body : '';
		const delta = body.includes('draft marker')
			? 'Draft answer'
			: body.includes('published marker')
				? 'Published answer'
				: 'Unedited';
		const frames = [
			{ type: 'response.created', response: { id: 'resp_1', created_at: 0, model: 'gpt-4o-mini' } },
			{
				type: 'response.output_item.added',
				output_index: 0,
				item: { type: 'message', id: 'msg_1' },
			},
			{ type: 'response.output_text.delta', item_id: 'msg_1', delta },
			{ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } },
		];
		return new Response(
			frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
			{
				headers: { 'Content-Type': 'text/event-stream' },
			},
		);
	},
}));

beforeAll(async () => await testModules.loadModules(['skills', 'agents']));
setupTestServer({ endpointGroups: ['publicApi'] });

beforeAll(async () => {
	await initCredentialsTypes();
	Container.get(InstanceSettings).markAsLeader();
	await Container.get(McpSettingsService).setEnabled(true);
});

async function memberCall(): Promise<Call> {
	const keys = Container.get(McpServerApiKeyService);
	const key = await keys.rotateApiKey(await createMember());
	const grant = await keys.authenticate(key.apiKey);
	if (!grant) throw new Error('Cannot authenticate the instance key');
	return {
		...grant,
		ctx: {
			security: {
				subject: principalFromUser(grant.user),
				authMethod: 'api-key',
				apiKeyScopes: [...grant.scopes],
			},
		},
		signal: new AbortController().signal,
	};
}

const saved = z.object({
	id: z.string(),
	configHash: z.string(),
	config: z.record(z.string(), z.unknown()),
});

it('runs published and draft versions separately and reads the recorded session with an instance key', async () => {
	const catalog = new Catalog([...publicActions(), ...agentActions()]);
	const member = await memberCall();
	const credential = await saveCredential(
		{
			name: 'Local model',
			type: 'openAiApi',
			data: { apiKey: 'test-key', url: 'https://model.invalid/v1' },
		},
		{ user: member.user, role: 'credential:owner' },
	);
	const name = 'Reporter';
	const created = saved.parse(
		await catalog.execute(member, 'create_agent', {
			body: {
				name,
				config: {
					name,
					model: 'openai/gpt-4o-mini',
					credential: credential.id,
					instructions: 'Initial instructions',
				},
			},
		}),
	);
	const params = { agentId: created.id };
	await expect(
		catalog.execute(member, 'read_operation', { name: 'validate_agent', input: params }),
	).resolves.toMatchObject({ status: 'valid', issues: [] });
	await expect(
		catalog.execute(await memberCall(), 'call_agent', { ...params, message: 'Hello' }),
	).rejects.toThrow('Agent not available');
	const edit = async (instructions: string) => {
		const current = saved.parse(await catalog.execute(member, 'get_agent', { params }));
		await catalog.execute(member, 'update_agent', {
			params,
			body: { config: { ...current.config, instructions }, configHash: current.configHash },
		});
	};
	await edit('Use the published marker.');
	await expect(
		catalog.execute(member, 'publish_agent', { params, body: {} }),
	).resolves.toMatchObject({ activeVersionId: expect.any(String) });
	await edit('Use the draft marker.');
	const run = await catalog.execute(member, 'call_agent', { ...params, message: 'First request' });
	expect(run).toMatchObject({ status: 'completed', response: 'Published answer' });
	const { sessionId } = z.object({ sessionId: z.string() }).parse(run);
	await expect(
		catalog.execute(member, 'call_agent', { ...params, sessionId, message: 'Next request' }),
	).resolves.toMatchObject({ sessionId, response: 'Published answer' });
	await expect(
		catalog.execute(member, 'read_operation', {
			name: 'get_agent_session',
			input: { ...params, sessionId },
		}),
	).resolves.toMatchObject({
		executions: [
			{ message: 'First request', response: 'Published answer', status: 'success' },
			{ message: 'Next request', response: 'Published answer', status: 'success' },
		],
	});
	await expect(
		catalog.execute(member, 'call_agent', { ...params, mode: 'draft_live', message: 'Preview' }),
	).resolves.toMatchObject({ status: 'completed', response: 'Draft answer' });
	const published = { name: 'list_agent_sessions', input: params };
	await expect(catalog.execute(member, 'read_operation', published)).resolves.toMatchObject({
		sessions: [{ sessionId, mode: 'published', status: 'succeeded' }],
	});
	await expect(
		catalog.execute(member, 'destructive_operation', {
			name: 'delete_agent_session',
			input: { ...params, sessionId },
		}),
	).resolves.toEqual({ deleted: true, sessionId });
	await expect(catalog.execute(member, 'read_operation', published)).resolves.toEqual({
		sessions: [],
		nextCursor: null,
	});
	await expect(
		catalog.execute(member, 'read_operation', {
			name: 'list_agent_sessions',
			input: { ...params, version: 'draft' },
		}),
	).resolves.toMatchObject({ sessions: [{ mode: 'draft_live' }] });
});
