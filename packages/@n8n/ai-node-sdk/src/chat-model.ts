import {
	BaseChatModel as InternalBaseChatModel,
	type ChatModel as InternalChatModel,
	type ChatModelConfig as InternalChatModelConfig,
} from '@n8n/ai-utilities';

/** @deprecated n8n Agents run only OpenAI-compatible models. Use `supplyModel` with `type: 'openai'`. */
export type ChatModelConfig = InternalChatModelConfig;

/** @deprecated n8n Agents run only OpenAI-compatible models. Use `supplyModel` with `type: 'openai'`. */
export type ChatModel<T extends ChatModelConfig = ChatModelConfig> = InternalChatModel<T>;

/** @deprecated n8n Agents run only OpenAI-compatible models. Use `supplyModel` with `type: 'openai'`. */
export const BaseChatModel = InternalBaseChatModel;
/** @deprecated n8n Agents run only OpenAI-compatible models. Use `supplyModel` with `type: 'openai'`. */
export type BaseChatModel<T extends ChatModelConfig = ChatModelConfig> = InternalBaseChatModel<T>;
