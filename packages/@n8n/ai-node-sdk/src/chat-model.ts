import {
	BaseChatModel as InternalBaseChatModel,
	supplyModel as internalSupplyModel,
	type ChatModel as InternalChatModel,
	type ChatModelConfig as InternalChatModelConfig,
	type OpenAiModel,
	type SupplyModelOptions,
} from '@n8n/ai-utilities';

type SupplyContext = Parameters<typeof internalSupplyModel>[0];
type SupplyResult = ReturnType<typeof internalSupplyModel>;

/**
 * Settings of a custom chat model.
 *
 * @deprecated Supply an OpenAI-compatible model with `supplyModel(this, { type: 'openai', ... })`
 * instead. n8n Agents run only OpenAI-compatible models, and a later AI Node SDK version removes
 * custom chat models.
 */
export type ChatModelConfig = InternalChatModelConfig;

/**
 * A custom chat model that sends its own requests.
 *
 * @deprecated Supply an OpenAI-compatible model with `supplyModel(this, { type: 'openai', ... })`
 * instead. n8n Agents run only OpenAI-compatible models, and a later AI Node SDK version removes
 * custom chat models.
 */
export type ChatModel<TConfig extends InternalChatModelConfig = InternalChatModelConfig> =
	InternalChatModel<TConfig>;

/**
 * Base class for a custom chat model.
 *
 * @deprecated Supply an OpenAI-compatible model with `supplyModel(this, { type: 'openai', ... })`
 * instead. n8n Agents run only OpenAI-compatible models, and a later AI Node SDK version removes
 * custom chat models.
 */
export const BaseChatModel = InternalBaseChatModel;

/**
 * Base class for a custom chat model.
 *
 * @deprecated Supply an OpenAI-compatible model with `supplyModel(this, { type: 'openai', ... })`
 * instead. n8n Agents run only OpenAI-compatible models, and a later AI Node SDK version removes
 * custom chat models.
 */
export type BaseChatModel<TConfig extends InternalChatModelConfig = InternalChatModelConfig> =
	InternalBaseChatModel<TConfig>;

/**
 * Supplies an OpenAI-compatible chat model. n8n builds the client, so the model runs in
 * workflows and in n8n Agents.
 */
export function supplyModel(ctx: SupplyContext, model: OpenAiModel): SupplyResult;
/**
 * Supplies a custom chat model.
 *
 * @deprecated Supply an OpenAI-compatible model with `supplyModel(this, { type: 'openai', ... })`
 * instead. n8n Agents run only OpenAI-compatible models, and a later AI Node SDK version removes
 * custom chat models.
 */
export function supplyModel(ctx: SupplyContext, model: InternalChatModel): SupplyResult;
export function supplyModel(ctx: SupplyContext, model: SupplyModelOptions): SupplyResult;
export function supplyModel(ctx: SupplyContext, model: SupplyModelOptions): SupplyResult {
	return internalSupplyModel(ctx, model);
}
