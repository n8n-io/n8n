import { createRequire } from 'node:module';
import type {
	INodeType,
	INodeTypeDescription,
	ISupplyDataFunctions,
	SupplyData,
} from 'n8n-workflow';
import { jsonParse, NodeConnectionTypes } from 'n8n-workflow';

// From the @langchain/core copy of nodes-langchain: a dependency here adds a second copy (see pnpm-workspace.yaml).
const requireLangChain = createRequire(require.resolve('@n8n/n8n-nodes-langchain/package.json'));
const { BaseChatModel } = requireLangChain('@langchain/core/language_models/chat_models') as {
	BaseChatModel: new (fields: object) => object;
};
const { N8nLlmTracing } = requireLangChain('@n8n/ai-utilities') as {
	N8nLlmTracing: new (executionFunctions: ISupplyDataFunctions) => object;
};
const { AIMessage, ToolMessage } = requireLangChain('@langchain/core/messages') as {
	AIMessage: new (fields: { content: string; tool_calls?: ToolCall[] }) => object;
	ToolMessage: { isInstance: (message: unknown) => boolean };
};

type ToolCall = { name: string; args: Record<string, unknown>; id: string; type: 'tool_call' };

export type ScriptRound =
	| { toolCalls: Array<{ name: string; args: Record<string, unknown>; id?: string }> }
	| { text: string };

export const TEST_CHAT_MODEL_TYPE = 'test.chatModel';

export const TEST_CHAT_MODEL_ANSWER = 'Hello from the test chat model';

export const TEST_CHAT_MODEL_FAILING_PROMPT = 'Fail this call';

export const TEST_CHAT_MODEL_TOKEN_USAGE = {
	completionTokens: 7,
	promptTokens: 5,
	totalTokens: 12,
};

// Each agent run (the next item, the next loop pass) sends a new conversation,
// and every call sends the whole conversation. So the number of tool results in
// the prompt selects the round. This is not correct when a memory sub-node adds
// tool messages of earlier runs to the prompt: with a memory sub-node, use a script without tool calls.
function nextRoundIndex(script: ScriptRound[], toolResults: number): number {
	let answered = 0;
	for (const [index, round] of script.entries()) {
		if (answered === toolResults) return index;
		if (!('toolCalls' in round)) break;
		answered += round.toolCalls.length;
	}
	throw new Error(`The script has no round after ${toolResults} tool results`);
}

class ScriptedChatModel extends BaseChatModel {
	constructor(
		private readonly script: ScriptRound[],
		callbacks: object[],
	) {
		super({ callbacks, maxRetries: 0 });
	}

	_llmType() {
		return 'scripted';
	}

	bindTools() {
		return this;
	}

	async _generate(messages: Array<{ content: unknown }>) {
		if (messages.some(({ content }) => content === TEST_CHAT_MODEL_FAILING_PROMPT)) {
			throw new Error('The test chat model failed');
		}
		const toolResults = messages.filter((message) => ToolMessage.isInstance(message)).length;
		const roundIndex = nextRoundIndex(this.script, toolResults);
		const round = this.script[roundIndex];
		let message: object;
		let text = '';
		if ('toolCalls' in round) {
			message = new AIMessage({
				content: '',
				tool_calls: round.toolCalls.map(({ name, args, id }, i) => ({
					name,
					args,
					id: id ?? `call_${roundIndex}_${i}`,
					type: 'tool_call',
				})),
			});
		} else {
			text = round.text;
			message = new AIMessage({ content: text });
		}
		return await Promise.resolve({
			generations: [{ message, text }],
			llmOutput: { tokenUsage: TEST_CHAT_MODEL_TOKEN_USAGE },
		});
	}
}

export function testChatModelNode(script: ScriptRound[]) {
	return {
		id: 'model',
		name: 'Chat Model',
		type: TEST_CHAT_MODEL_TYPE,
		parameters: { script: JSON.stringify(script) },
	};
}

export class TestChatModel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Test Chat Model',
		name: 'chatModel',
		group: ['transform'],
		version: 1,
		description: `Plays a script of tool calls and final texts, and fails the prompt "${TEST_CHAT_MODEL_FAILING_PROMPT}"`,
		defaults: { name: 'Test Chat Model' },
		inputs: [],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		properties: [
			{
				displayName: 'Script',
				name: 'script',
				type: 'json',
				default: JSON.stringify([{ text: TEST_CHAT_MODEL_ANSWER }]),
			},
		],
	};

	async supplyData(this: ISupplyDataFunctions): Promise<SupplyData> {
		const script = jsonParse<ScriptRound[]>(this.getNodeParameter('script', 0) as string);
		return await Promise.resolve({
			// As real chat model nodes do, so v1 records each call.
			response: new ScriptedChatModel(script, [new N8nLlmTracing(this)]),
		});
	}
}
