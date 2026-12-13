import { createRequire } from 'node:module';
import type { INodeType, INodeTypeDescription, SupplyData } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

// From the @langchain/core copy of nodes-langchain: a dependency here adds a second copy (see pnpm-workspace.yaml).
const { FakeListChatModel } = createRequire(
	require.resolve('@n8n/n8n-nodes-langchain/package.json'),
)('@langchain/core/utils/testing') as {
	FakeListChatModel: new (fields: { responses: string[] }) => object;
};

export const TEST_CHAT_MODEL_TYPE = 'test.chatModel';

export const TEST_CHAT_MODEL_ANSWER = 'Hello from the test chat model';

// Temporary: replace with the scripted chat model of https://linear.app/n8n/issue/CET-1288
export class TestChatModel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Test Chat Model',
		name: 'chatModel',
		group: ['transform'],
		version: 1,
		description: 'Answers every prompt with one fixed text',
		defaults: { name: 'Test Chat Model' },
		inputs: [],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		properties: [],
	};

	async supplyData(): Promise<SupplyData> {
		return await Promise.resolve({
			response: new FakeListChatModel({ responses: [TEST_CHAT_MODEL_ANSWER] }),
		});
	}
}
