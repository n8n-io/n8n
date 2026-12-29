import { getModelCallContext } from '@n8n/ai-utilities/model-usage';
import type { AgentJsonConfig } from '@n8n/api-types';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { mockInstance } from '@n8n/backend-test-utils';
import type { OutboundHttp } from '@n8n/backend-network';
import type { User, UserRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsHelper } from '@/credentials-helper';
import { AiGatewayService } from '@/services/ai-gateway.service';

import type { ProjectAgent } from '../../entities/agent.entity';
import type { AgentRepository } from '../../repositories/agent.repository';
import { decryptAgentCredential } from '../../utils/decrypt-agent-credential';
import { TestChatModelService } from '../test-chat-model.service';

vi.mock('../../utils/decrypt-agent-credential', () => ({ decryptAgentCredential: vi.fn() }));

const owner = { userId: 'user-1', agentId: 'agent-1', projectId: 'project-1' };

function setup() {
	mockInstance(CredentialsHelper);
	const gateway = mockInstance(AiGatewayService);
	const user = { id: 'user-1', disabled: false } as User;
	const users = mock<UserRepository>();
	users.findByIdWithRole.mockResolvedValue(user);
	const agents = mock<AgentRepository>();
	const saveDraft = (schema: Partial<AgentJsonConfig>) =>
		agents.findByIdAndProjectId.mockResolvedValue({ schema } as ProjectAgent);
	saveDraft({ model: 'anthropic/model-a', credential: 'cred-a' });
	const credentials = mock<CredentialsService>();
	credentials.findCredentialAnAgentCanUse.mockImplementation(async (id) => ({
		id,
		name: id,
		type: 'anthropicApi',
	}));
	vi.mocked(decryptAgentCredential).mockImplementation(async (_helper, { id }) => ({
		apiKey: `key-of-${id}`,
	}));
	const send = vi.fn(
		async (_input: unknown, _init?: RequestInit) => await Promise.resolve(new Response('{}')),
	);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(
		mock<ReturnType<OutboundHttp['transport']>>({ asCustomFetch: () => send }),
	);
	const model = new TestChatModelService(agents, users, credentials, gateway, outboundHttp).forChat(
		owner,
	);
	return { model, user, users, credentials, saveDraft, gateway, send };
}

describe('TestChatModelService', () => {
	beforeEach(() => vi.clearAllMocks());

	it('reads the draft and the access of the user again at each use', async () => {
		const { model, credentials, saveDraft, users, user } = setup();

		await expect(model.resolve()).resolves.toMatchObject({
			id: 'anthropic/model-a',
			apiKey: 'key-of-cred-a',
		});
		expect(credentials.findCredentialAnAgentCanUse).toHaveBeenLastCalledWith(
			'cred-a',
			'project-1',
			user,
			undefined,
		);

		saveDraft({ model: 'openai/model-b', credential: 'cred-b' });
		const demoted = { id: 'user-1', disabled: false } as User;
		users.findByIdWithRole.mockResolvedValue(demoted);
		await expect(model.resolve()).resolves.toMatchObject({
			id: 'openai/model-b',
			apiKey: 'key-of-cred-b',
		});
		expect(credentials.findCredentialAnAgentCanUse.mock.lastCall?.[2]).toBe(demoted);
	});

	it.each<[string, (ctx: ReturnType<typeof setup>) => void]>([
		[
			'lost the access to the credential',
			({ credentials }) => credentials.findCredentialAnAgentCanUse.mockResolvedValue(null),
		],
		[
			'is disabled',
			({ users }) => users.findByIdWithRole.mockResolvedValue({ disabled: true } as User),
		],
		['was deleted', ({ users }) => users.findByIdWithRole.mockResolvedValue(null)],
		// Without this check the model SDK would read the key from the environment of the server.
		['has a draft without a credential', ({ saveDraft }) => saveDraft({ model: 'anthropic/a' })],
	])('gives no model to a user who %s', async (_case, change) => {
		const ctx = setup();
		change(ctx);

		await expect(ctx.model.isUsable()).resolves.toBe(false);
		await expect(ctx.model.resolve()).rejects.toThrow();
		expect(decryptAgentCredential).not.toHaveBeenCalled();
	});

	it('reads no secret to tell whether the model is usable', async () => {
		const { model } = setup();

		await expect(model.isUsable()).resolves.toBe(true);
		expect(decryptAgentCredential).not.toHaveBeenCalled();
	});

	it('uses gateway credits for the agent, and refreshes the token of a request', async () => {
		const { model, saveDraft, gateway, send } = setup();
		saveDraft({ model: 'openai/model-b', credential: AI_GATEWAY_MANAGED_TAG });
		gateway.isEnabled.mockReturnValue(true);
		gateway.getCredentialTypeForProvider.mockResolvedValue('openAiApi');
		gateway.getSyntheticCredential
			.mockResolvedValueOnce({ apiKey: 'token-1', url: 'https://gateway.example/v1' })
			.mockResolvedValue({ apiKey: 'token-2', url: 'https://gateway.example/v1' });

		await expect(model.isUsable()).resolves.toBe(true);
		await expect(model.resolve()).resolves.toMatchObject({ apiKey: 'token-1' });
		await model.fetch('https://gateway.example/v1/responses', {
			headers: { authorization: 'Bearer token-1' },
		});

		expect(gateway.getSyntheticCredential).toHaveBeenCalledWith({
			credentialType: 'openAiApi',
			...owner,
		});
		expect(new Headers(send.mock.calls[0][1]?.headers).get('authorization')).toBe('Bearer token-2');
	});

	it('counts the calls for the agent, apart from its own runs', async () => {
		const { model } = setup();

		const context = await model.run(async () => await Promise.resolve(getModelCallContext()));

		expect(context).toMatchObject({ callerType: 'agent', executionMode: 'evaluation', ...owner });
	});
});
