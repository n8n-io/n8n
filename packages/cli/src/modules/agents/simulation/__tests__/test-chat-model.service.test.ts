import { budgetMonthKey } from '@n8n/agents';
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

import { AgentBudgetAlertService } from '../../agent-budget-alert.service';
import { AgentSpendLedger } from '../../budget-guardrail';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { AgentRepository } from '../../repositories/agent.repository';
import { decryptAgentCredential } from '../../utils/decrypt-agent-credential';
import { TestChatModelService } from '../test-chat-model.service';

vi.mock('../../utils/decrypt-agent-credential', () => ({ decryptAgentCredential: vi.fn() }));

const owner = { userId: 'user-1', agentId: 'agent-1', projectId: 'project-1' };

function setup(testChatId?: string) {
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
		{
			...owner,
			testChatId,
		},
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

	describe('with a budget on the agent', () => {
		const month = budgetMonthKey('agent-1');
		const budget = { enabled: true, sessionCostCapUsd: 1, monthlyBudgetUsd: 10 };

		function setupBudget(spent: Record<string, number>, enabled = true) {
			const ledger = mockInstance(AgentSpendLedger);
			ledger.read.mockImplementation(async (key) => spent[key] ?? 0);
			ledger.add.mockResolvedValue([]);
			const ctx = setup('chat-1');
			ctx.saveDraft({
				model: 'anthropic/model-a',
				credential: 'cred-a',
				config: { guardrails: { budget: { ...budget, enabled } } },
			} as Partial<AgentJsonConfig>);
			return { ...ctx, ledger };
		}

		it.each([
			['money left', {}, true],
			['a spent session', { 'chat-1': 1 }, false],
			['a spent month', { [month]: 10 }, false],
		])('knows whether one more call is allowed with %s', async (_case, spent, allowed) => {
			const { model } = setupBudget(spent);

			await expect(model.hasBudget()).resolves.toBe(allowed);
		});

		it('adds a call to the session and the month of the agent', async () => {
			const { model, ledger } = setupBudget({});
			const hook = (await model.guardrails())?.hooks[0];

			await hook?.after?.(
				{ callId: 'call-1', model: 'anthropic/model-a', source: 'turn', input: '' },
				{ promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 0.25 },
			);

			expect(ledger.add).toHaveBeenCalledWith('call-1', [
				{ key: 'chat-1', usd: 0.25 },
				{ key: month, usd: 0.25 },
			]);
		});

		it('sends the review of the monthly alert when a simulated reply crosses the line', async () => {
			const alerts = mockInstance(AgentBudgetAlertService);
			const { model, ledger, saveDraft } = setupBudget({ [month]: 8.5 });
			const review = { id: 'review-1', name: 'Finance', method: 'workflow', workflowId: 'wf-1' };
			saveDraft({
				model: 'anthropic/model-a',
				credential: 'cred-a',
				hitlConfigurations: [review],
				config: {
					guardrails: {
						budget: { ...budget, alertThresholdPercent: 80, alertConfigurationId: 'review-1' },
					},
				},
			} as unknown as Partial<AgentJsonConfig>);
			ledger.add.mockResolvedValue([{ key: month, previousUsd: 7.5, totalUsd: 8.5 }]);
			const hook = (await model.guardrails())?.hooks[0];

			await hook?.after?.(
				{ callId: 'call-1', model: 'anthropic/model-a', source: 'turn', input: '' },
				{ promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 1 },
			);

			await vi.waitFor(() =>
				expect(alerts.notifyMonthlyThreshold).toHaveBeenCalledWith({
					agentId: 'agent-1',
					alertThresholdPercent: 80,
					alertConfigurationId: 'review-1',
					approvalContext: expect.objectContaining({
						agentId: 'agent-1',
						projectId: 'project-1',
						configurations: [review],
					}),
					monthlyBudgetUsd: 10,
					monthSpendUsd: 8.5,
				}),
			);
		});

		it('leaves a user who lost the access to the check of the credential', async () => {
			const { model, users } = setupBudget({ 'chat-1': 1 });
			users.findByIdWithRole.mockResolvedValue(null);

			await expect(model.hasBudget()).resolves.toBe(true);
			await expect(model.resolve()).rejects.toThrow('The user of this test chat has no access.');
		});

		it('sets no limit when the budget is off', async () => {
			const { model } = setupBudget({ 'chat-1': 99 }, false);

			await expect(model.hasBudget()).resolves.toBe(true);
			await expect(model.guardrails()).resolves.toBeUndefined();
		});
	});
});
