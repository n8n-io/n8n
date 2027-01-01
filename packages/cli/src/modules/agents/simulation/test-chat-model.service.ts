import {
	createBudgetGuardrail,
	type ExecutionOptions,
	type FetchFn,
	type RunOptions,
} from '@n8n/agents';
import {
	AI_GATEWAY_MANAGED_TAG,
	MANAGED_CREDENTIAL_TOKEN,
	type AgentHitlConfiguration,
	type BudgetGuardrailConfig,
} from '@n8n/api-types';
import { OutboundHttp } from '@n8n/backend-network';
import { UserRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

import {
	budgetChargeOptions,
	withBudgetGuardrail,
	type BudgetAttachInput,
} from '../budget-guardrail';
import { resolveCredentialAwareModelConfig } from '../json-config/model-config';
import { AgentRepository } from '../repositories/agent.repository';
import { createAgentCredentialProvider } from '../utils/agent-credential-provider';
import { runAgentSideModelCalls } from '../utils/agent-side-model-calls';
import type { SimulatorModel } from './tool-simulation.contracts';

export interface TestChatModelOwner {
	userId: string;
	agentId: string;
	projectId: string;
	/** The thread of the test chat. The session budget of the agent counts by it. */
	testChatId?: string;
}

/**
 * The model that makes up replies in a test chat: the model and the credential of the agent. There
 * is no other source, so a test chat never uses a model key of the server or the Assistant.
 *
 * A world lives longer than one turn. So each use reads the draft and the user again, and checks
 * the access to the credential as a turn of the agent does.
 */
@Service()
export class TestChatModelService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly userRepository: UserRepository,
		private readonly credentialsService: CredentialsService,
		private readonly aiGatewayService: AiGatewayService,
		private readonly outboundHttp: OutboundHttp,
	) {}

	forChat(owner: TestChatModelOwner): SimulatorModel {
		const proxyFetch = createAiProxyFetch(this.outboundHttp);
		// The provider of the last use knows the current gateway token.
		let modelFetch: FetchFn = proxyFetch;
		return {
			isUsable: async () => await this.isUsable(owner),
			resolve: async () => {
				const { user, model, credential, responsesApiEnabled } = await this.read(owner);
				const provider = createAgentCredentialProvider(
					this.credentialsService,
					owner.projectId,
					user,
					owner.agentId,
				);
				const resolved = await resolveCredentialAwareModelConfig(model, credential, provider, {
					responsesApiEnabled,
				});
				modelFetch = provider.createAiGatewayTokenRefreshFetch(proxyFetch);
				return resolved;
			},
			fetch: async (input, init) => await modelFetch(input, init),
			plain: true,
			hasBudget: async () => await this.hasBudget(owner),
			guardrails: async () =>
				withBudgetGuardrail<RunOptions & ExecutionOptions>({}, await this.budgetInput(owner))
					.guardrails,
			run: async (call) =>
				await runAgentSideModelCalls(
					{ agentId: owner.agentId, projectId: owner.projectId, user: { id: owner.userId } },
					call,
				),
		};
	}

	/**
	 * The budget rows that a turn of the agent in the same chat uses. The monthly alert comes only
	 * once, so a simulated reply that crosses the line sends the same review as a turn.
	 */
	private async budgetInput(owner: TestChatModelOwner): Promise<BudgetAttachInput> {
		const { agentId, projectId, testChatId } = owner;
		const { budget, configurations } = await this.read(owner);
		return {
			budget,
			agentId,
			sessionId: testChatId,
			...(budget?.alertConfigurationId && {
				alertConfigurationId: budget.alertConfigurationId,
				// A budget alert goes to a workflow, never to a channel, so it needs no integration.
				approvalContext: { agentId, projectId, published: false, integrations: [], configurations },
			}),
		};
	}

	private async hasBudget(owner: TestChatModelOwner): Promise<boolean> {
		let input: BudgetAttachInput;
		try {
			input = await this.budgetInput(owner);
		} catch (error) {
			// `resolve` stops the call then, and the user reads what to check.
			if (error instanceof UserError) return true;
			throw error;
		}
		const charge = budgetChargeOptions(input);
		if (!charge) return true;
		const decision = await createBudgetGuardrail(charge).before?.({
			callId: '',
			model: '',
			source: 'turn',
			input: undefined,
		});
		return decision?.action !== 'stop';
	}

	/** Reads no secret and calls no model. */
	private async isUsable(owner: TestChatModelOwner): Promise<boolean> {
		let config: ReadModel;
		try {
			config = await this.read(owner);
		} catch (error) {
			if (error instanceof UserError) return false;
			throw error;
		}
		if (config.credential === AI_GATEWAY_MANAGED_TAG) return this.aiGatewayService.isEnabled();
		const credential = await this.credentialsService.findCredentialAnAgentCanUse(
			config.credential,
			owner.projectId,
			config.user,
		);
		return credential !== null;
	}

	private async read({ userId, agentId, projectId }: TestChatModelOwner): Promise<ReadModel> {
		const [user, agent] = await Promise.all([
			this.userRepository.findByIdWithRole(userId),
			this.agentRepository.findByIdAndProjectId(agentId, projectId),
		]);
		if (!user || user.disabled) throw new UserError('The user of this test chat has no access.');
		const { model, credential, config, hitlConfigurations } = agent?.schema ?? {};
		// A model without a credential would make the model SDK read a key of the server.
		if (!model || !credential || credential === MANAGED_CREDENTIAL_TOKEN) {
			throw new UserError('This agent has no model and credential.');
		}
		return {
			user,
			model,
			credential,
			responsesApiEnabled: config?.responsesApiEnabled,
			budget: config?.guardrails?.budget,
			configurations: hitlConfigurations ?? [],
		};
	}
}

interface ReadModel {
	user: User;
	model: string;
	credential: string;
	responsesApiEnabled: boolean | undefined;
	budget: BudgetGuardrailConfig | undefined;
	configurations: AgentHitlConfiguration[];
}
