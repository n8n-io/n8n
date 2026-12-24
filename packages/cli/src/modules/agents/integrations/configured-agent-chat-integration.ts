import type { AgentIntegrationConfig } from '@n8n/api-types';
import { UnexpectedError } from '@n8n/errors';
import type { Author, Message, Thread } from 'chat';

import { isIntegrationOfType } from '../utils/agent-channel';
import {
	AgentChatIntegration,
	type AgentChatIntegrationContext,
	type BridgeExecutionContext,
	type BridgeMessageContextParams,
	type VerifiedSender,
} from './agent-chat-integration';
import type { ChatAccessConversation } from './channel-chat-access';

type IntegrationType = AgentIntegrationConfig['type'];
export type IntegrationConfigFor<Type extends IntegrationType> = Extract<
	AgentIntegrationConfig,
	{ type: Type }
>;

type IncomingMessage<Config> = { message: Message<unknown>; integration: Config };
type NewMention<Config> = IncomingMessage<Config> & { thread: Thread<unknown, unknown> };

/** Validate configs at dispatch so platform hooks can use their own settings directly. */
export abstract class ConfiguredAgentChatIntegration<
	Type extends IntegrationType,
> extends AgentChatIntegration {
	abstract readonly type: Type;

	override isUserAllowed(
		author: Author,
		integration: AgentIntegrationConfig | undefined,
		sender?: VerifiedSender,
		conversation?: ChatAccessConversation,
	): boolean {
		return (
			isIntegrationOfType(integration, this.type) &&
			this.isUserAllowedForConfig(author, integration, sender, conversation)
		);
	}

	override async prepareSentThread(
		thread: Thread<unknown, unknown>,
		integration: AgentIntegrationConfig,
	): Promise<void> {
		if (isIntegrationOfType(integration, this.type)) {
			await this.prepareSentThreadForConfig(thread, integration);
		}
	}

	override shouldHandleInboundMessage(params: IncomingMessage<AgentIntegrationConfig>): boolean {
		const { integration } = params;
		return (
			isIntegrationOfType(integration, this.type) &&
			this.shouldHandleInboundMessageForConfig({ ...params, integration })
		);
	}

	override shouldSubscribeToNewMention({
		integration,
		...params
	}: Omit<NewMention<AgentIntegrationConfig>, 'integration'> & {
		integration?: AgentIntegrationConfig;
	}): boolean {
		return (
			isIntegrationOfType(integration, this.type) &&
			this.shouldSubscribeToNewMentionForConfig({ ...params, integration })
		);
	}

	override async createAdapter(ctx: AgentChatIntegrationContext): Promise<unknown> {
		return await this.createAdapterForConfig({
			...ctx,
			integration: this.requireMatchingConfig(ctx.integration),
		});
	}

	override async createBridgeExecutionContext(
		params: BridgeMessageContextParams,
	): Promise<BridgeExecutionContext> {
		return await this.createBridgeExecutionContextForConfig({
			...params,
			integration: this.requireMatchingConfig(params.integration),
		});
	}

	private requireMatchingConfig(integration: AgentIntegrationConfig): IntegrationConfigFor<Type> {
		if (!isIntegrationOfType(integration, this.type)) {
			throw new UnexpectedError('Agent integration received a config for a different platform', {
				extra: { expectedType: this.type, configType: integration?.type },
			});
		}
		return integration;
	}

	protected abstract isUserAllowedForConfig(
		author: Author,
		integration: IntegrationConfigFor<Type>,
		sender?: VerifiedSender,
		conversation?: ChatAccessConversation,
	): boolean;

	protected abstract prepareSentThreadForConfig(
		thread: Thread<unknown, unknown>,
		integration: IntegrationConfigFor<Type>,
	): Promise<void>;

	protected abstract shouldHandleInboundMessageForConfig(
		params: IncomingMessage<IntegrationConfigFor<Type>>,
	): boolean;

	protected abstract shouldSubscribeToNewMentionForConfig(
		params: NewMention<IntegrationConfigFor<Type>>,
	): boolean;

	protected abstract createAdapterForConfig(
		ctx: AgentChatIntegrationContext<IntegrationConfigFor<Type>>,
	): Promise<unknown>;

	protected abstract createBridgeExecutionContextForConfig(
		params: BridgeMessageContextParams<IntegrationConfigFor<Type>>,
	): Promise<BridgeExecutionContext>;
}
