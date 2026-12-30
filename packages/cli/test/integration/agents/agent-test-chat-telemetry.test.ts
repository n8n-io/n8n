import type { AgentJsonConfig } from '@n8n/api-types';
import { testModules } from '@n8n/backend-test-utils';
import { TelemetryProxy } from '@n8n/backend-services';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { jsonParse } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { CredentialsService } from '@/credentials/credentials.service';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';
import { createAgentCredentialProvider } from '@/modules/agents/utils/agent-credential-provider';
import { AgentTestRunService } from '@/modules/agents/agent-test-run.service';
import { SafeTestingFlagGate } from '@/modules/agents/simulation/safe-testing-flag-gate';

import { createAgent } from '../shared/db/agents';
import { saveCredential } from '../shared/db/credentials';
import { createOwner } from '../shared/db/users';
import { initCredentialsTypes, setupTestServer } from '../shared/utils';
import { plainReply, streamedReply } from './scripted-openai';

/**
 * The dashboard joins the events of a test chat by `thread_id`. Each event has its own emitter, so
 * only a run of the real services shows that they send the same ID. The model reply is scripted.
 */
vi.mock('@/utils/ai-proxy-fetch', async (importOriginal) => {
	const original = await importOriginal<typeof import('@/utils/ai-proxy-fetch')>();
	return {
		...original,
		createAiProxyFetch: () => async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = jsonParse<{ stream?: boolean }>(
				typeof init?.body === 'string' ? init.body : '{}',
			);
			return body.stream ? streamedReply('Hello') : plainReply('Scripted title');
		},
	};
});

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

setupTestServer({ endpointGroups: ['ai'] });

describe('telemetry of an agent test chat', () => {
	beforeAll(async () => {
		await initCredentialsTypes();
	});

	afterEach(() => vi.restoreAllMocks());

	async function createDraftAgent() {
		const user = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id);
		const credential = await saveCredential(
			{ name: 'OpenAI', type: 'openAiApi', data: { apiKey: 'sk-test-scripted' } },
			{ project, role: 'credential:owner' },
		);
		const schema: AgentJsonConfig = {
			name: 'Test chat agent',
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
		return { user, project, agent };
	}

	it.each([
		{ surface: 'the preview chat', source: 'chat', previewChat: true },
		{ surface: 'the test tool of the Assistant', source: 'instance-ai', previewChat: false },
	])(
		'sends the thread ID and the source of the session start for $surface',
		async ({ source, previewChat }) => {
			const { user, project, agent } = await createDraftAgent();
			vi.spyOn(Container.get(SafeTestingFlagGate), 'isEnabled').mockResolvedValue(true);
			const telemetry = Container.get(TelemetryProxy);
			vi.spyOn(telemetry, 'isEnabled').mockReturnValue(true);
			const track = vi.spyOn(telemetry, 'track');
			const sent = (event: { name: string }) =>
				track.mock.calls
					.filter(([tracked]: unknown[]) => tracked === event)
					.map(([, properties]: unknown[]) => properties);

			const result = await Container.get(AgentTestRunService).executeDraftRun({
				agentId: agent.id,
				projectId: project.id,
				user,
				message: 'Hi',
				credentialProvider: createAgentCredentialProvider(
					Container.get(CredentialsService),
					project.id,
					user,
				),
				previewChat,
				source,
				chatMode: 'test',
			});

			if (result.status !== 'completed') throw new Error(`The run ended as ${result.status}`);
			const chat = { thread_id: result.sessionId, source };
			const { AGENT_SESSION_STARTED, AGENT_TEST_RUN_STARTED, AGENT_TEST_RUN_TURN_FINISHED } =
				TELEMETRY_EVENT.AGENTS;
			// The session event waits for a flag, so it can come after the run.
			await vi.waitFor(() =>
				expect(sent(AGENT_SESSION_STARTED)).toEqual([expect.objectContaining(chat)]),
			);
			expect(sent(AGENT_TEST_RUN_STARTED)).toEqual([expect.objectContaining(chat)]);
			expect(sent(AGENT_TEST_RUN_TURN_FINISHED)).toEqual([expect.objectContaining(chat)]);
		},
		60_000,
	);
});
