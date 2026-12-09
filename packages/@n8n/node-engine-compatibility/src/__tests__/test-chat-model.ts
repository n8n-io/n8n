import { createRequire } from 'node:module';
import type {
	INodeType,
	INodeTypeDescription,
	ISupplyDataFunctions,
	SupplyData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

// From the copies nodes-langchain uses: a dependency here adds a second copy of
// @langchain/core (see pnpm-workspace.yaml).
const requireFromLangchain = createRequire(
	require.resolve('@n8n/n8n-nodes-langchain/package.json'),
);

type ChatResult = { generations: unknown[]; llmOutput?: Record<string, unknown> };

const { FakeListChatModel } = requireFromLangchain('@langchain/core/utils/testing') as {
	FakeListChatModel: new (fields: {
		responses: string[];
		callbacks: object[];
		maxRetries: number;
	}) => {
		_generate(
			messages: Array<{ content: unknown }>,
			options: unknown,
			runManager?: unknown,
		): Promise<ChatResult>;
	};
};

const { N8nLlmTracing } = requireFromLangchain('@n8n/ai-utilities') as {
	N8nLlmTracing: new (executionFunctions: ISupplyDataFunctions) => object;
};

export const TEST_CHAT_MODEL_TYPE = 'test.chatModel';

export const TEST_CHAT_MODEL_ANSWER = 'Hello from the test chat model';

export const TEST_CHAT_MODEL_FAILING_PROMPT = 'Fail this call';

export const TEST_CHAT_MODEL_TOKEN_USAGE = {
	completionTokens: 7,
	promptTokens: 5,
	totalTokens: 12,
};

class ReportingChatModel extends FakeListChatModel {
	async _generate(
		messages: Array<{ content: unknown }>,
		options: unknown,
		runManager?: unknown,
	): Promise<ChatResult> {
		if (messages.some(({ content }) => content === TEST_CHAT_MODEL_FAILING_PROMPT)) {
			throw new Error('The test chat model failed');
		}
		const result = await super._generate(messages, options, runManager);
		return { ...result, llmOutput: { tokenUsage: TEST_CHAT_MODEL_TOKEN_USAGE } };
	}

	// The model never calls a tool. The inherited method returns a plain FakeListChatModel,
	// which drops this class and its callbacks.
	bindTools() {
		return this;
	}
}

// Temporary: replace with the scripted chat model of https://linear.app/n8n/issue/CET-1288
export class TestChatModel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Test Chat Model',
		name: 'chatModel',
		group: ['transform'],
		version: 1,
		description: `Answers every prompt with one fixed text and fails the prompt "${TEST_CHAT_MODEL_FAILING_PROMPT}"`,
		defaults: { name: 'Test Chat Model' },
		inputs: [],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		properties: [],
	};

	async supplyData(this: ISupplyDataFunctions): Promise<SupplyData> {
		return await Promise.resolve({
			response: new ReportingChatModel({
				responses: [TEST_CHAT_MODEL_ANSWER],
				// As real chat model nodes do, so v1 records each call.
				callbacks: [new N8nLlmTracing(this)],
				maxRetries: 0,
			}),
		});
	}
}
