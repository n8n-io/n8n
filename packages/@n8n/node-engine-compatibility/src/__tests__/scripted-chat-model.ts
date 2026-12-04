import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import type {
	BaseChatModelCallOptions,
	BaseChatModelParams,
	BindToolsInput,
} from '@langchain/core/language_models/chat_models';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { AIMessageChunk, BaseMessage, ToolCall } from '@langchain/core/messages';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import type { Runnable } from '@langchain/core/runnables';
import { N8nLlmTracing } from '@n8n/ai-utilities';
import { isRecord } from '@n8n/utils/is-record';
import type {
	IDataObject,
	INodeType,
	INodeTypeDescription,
	ISupplyDataFunctions,
	SupplyData,
} from 'n8n-workflow';
import { jsonParse, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

export const SCRIPTED_CHAT_MODEL_TYPE = 'test.lmChatScripted';

export const DEFAULT_PROMPT_TOKENS = 10;

export const DEFAULT_COMPLETION_TOKENS = 5;

export type ScriptedToolCall = {
	name: string;
	args?: IDataObject;
	/**
	 * Omit to get `call_<round>_<index>`. Set `null` to send the call without an
	 * id. Any string, the empty string and repeats included, goes out unchanged.
	 */
	id?: string | null;
};

export type ScriptedTokenUsage = {
	promptTokens?: number;
	completionTokens?: number;
};

/** One model answer: either tool calls or the final text. */
export type ScriptedRound =
	| { toolCalls: ScriptedToolCall[]; tokenUsage?: ScriptedTokenUsage }
	| { text: string; tokenUsage?: ScriptedTokenUsage };

const isTokenUsage = (value: unknown): value is ScriptedTokenUsage =>
	isRecord(value) &&
	['promptTokens', 'completionTokens'].every(
		(key) => value[key] === undefined || typeof value[key] === 'number',
	);

const isToolCall = (value: unknown): value is ScriptedToolCall =>
	isRecord(value) &&
	typeof value.name === 'string' &&
	(value.args === undefined || isRecord(value.args)) &&
	(value.id === undefined || value.id === null || typeof value.id === 'string');

export const isScriptedRound = (value: unknown): value is ScriptedRound => {
	if (!isRecord(value)) return false;
	if (value.tokenUsage !== undefined && !isTokenUsage(value.tokenUsage)) return false;
	if ('text' in value) return typeof value.text === 'string' && !('toolCalls' in value);
	return (
		Array.isArray(value.toolCalls) &&
		value.toolCalls.length > 0 &&
		value.toolCalls.every(isToolCall)
	);
};

const toolResultsOf = (messages: BaseMessage[]) =>
	messages.filter((message) => ToolMessage.isInstance(message)).map((message) => message.text);

/**
 * Picks the round to answer from the tool messages in the prompt, so the model
 * keeps no state between calls. A tool call round counts as answered once the
 * prompt holds one tool message for each of its calls. A call that adds no
 * tool message, such as a call to an unknown tool, keeps the model on its round.
 */
export function selectRound(rounds: ScriptedRound[], messages: BaseMessage[]) {
	let unmatchedToolMessages = toolResultsOf(messages).length;
	for (const [index, round] of rounds.entries()) {
		if (!('toolCalls' in round) || unmatchedToolMessages < round.toolCalls.length) {
			return { round, index };
		}
		unmatchedToolMessages -= round.toolCalls.length;
	}
	throw new Error(`The script has no round left after its ${rounds.length} rounds`);
}

/** Expands `{{toolResults}}`, `{{lastToolResult}}` and `{{input}}` from the prompt. */
export function expandPlaceholders(text: string, messages: BaseMessage[]) {
	const toolResults = toolResultsOf(messages);
	const input = messages.filter((message) => HumanMessage.isInstance(message)).at(-1)?.text ?? '';
	return text
		.replaceAll('{{toolResults}}', () => toolResults.join('\n'))
		.replaceAll('{{lastToolResult}}', () => toolResults.at(-1) ?? '')
		.replaceAll('{{input}}', () => input);
}

const toToolCall = (call: ScriptedToolCall, round: number, index: number): ToolCall => ({
	type: 'tool_call',
	name: call.name,
	args: call.args ?? {},
	id: call.id === undefined ? `call_${round}_${index}` : (call.id ?? undefined),
});

/** A chat model that answers from a script instead of an LLM. */
export class ScriptedChatModel extends BaseChatModel {
	private readonly rounds: ScriptedRound[];

	constructor({ rounds, ...params }: BaseChatModelParams & { rounds: ScriptedRound[] }) {
		super(params);
		this.rounds = rounds;
	}

	_llmType() {
		return 'scripted';
	}

	/** The script decides every call, so the bound tools change nothing. */
	override bindTools(
		_tools: BindToolsInput[],
		kwargs?: Partial<BaseChatModelCallOptions>,
	): Runnable<BaseLanguageModelInput, AIMessageChunk, BaseChatModelCallOptions> {
		return this.withConfig(kwargs ?? {});
	}

	async _generate(messages: BaseMessage[]): Promise<ChatResult> {
		const { round, index } = selectRound(this.rounds, messages);
		const promptTokens = round.tokenUsage?.promptTokens ?? DEFAULT_PROMPT_TOKENS;
		const completionTokens = round.tokenUsage?.completionTokens ?? DEFAULT_COMPLETION_TOKENS;
		const totalTokens = promptTokens + completionTokens;

		const message =
			'toolCalls' in round
				? new AIMessage({
						content: '',
						tool_calls: round.toolCalls.map((call, i) => toToolCall(call, index, i)),
					})
				: new AIMessage({ content: expandPlaceholders(round.text, messages) });
		message.usage_metadata = {
			input_tokens: promptTokens,
			output_tokens: completionTokens,
			total_tokens: totalTokens,
		};

		return await Promise.resolve({
			generations: [{ text: message.text, message }],
			llmOutput: { tokenUsage: { promptTokens, completionTokens, totalTokens } },
		});
	}
}

/**
 * Supplies a `ScriptedChatModel` to an agent. The script sits in the `rounds`
 * parameter, as JSON or as an array, so the workflow stays serializable.
 */
export class LmChatScripted implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Scripted Chat Model',
		name: 'lmChatScripted',
		group: ['transform'],
		version: 1,
		description: 'Answers from a script, for tests',
		defaults: { name: 'Scripted Chat Model' },
		inputs: [],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		properties: [{ displayName: 'Rounds', name: 'rounds', type: 'json', default: '[]' }],
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const value = this.getNodeParameter('rounds', itemIndex);
		const rounds: unknown = typeof value === 'string' ? jsonParse(value) : value;
		if (!Array.isArray(rounds) || rounds.length === 0 || !rounds.every(isScriptedRound)) {
			throw new NodeOperationError(this.getNode(), 'The "rounds" parameter is not a valid script');
		}

		return await Promise.resolve({
			response: new ScriptedChatModel({ rounds, callbacks: [new N8nLlmTracing(this)] }),
		});
	}
}
