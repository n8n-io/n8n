import { FakeListChatModel } from '@langchain/core/utils/testing';
import type {
	INodeType,
	INodeTypeDescription,
	ISupplyDataFunctions,
	SupplyData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

export const TEST_CHAT_MODEL_TYPE = 'test.chatModel';

// Temporary. Replace with the shared scripted chat model of https://linear.app/n8n/issue/CET-1288
/** A chat model sub-node that answers every prompt with its `answer` parameter. */
export class TestChatModel implements INodeType {
	description = {
		displayName: 'Test Chat Model',
		name: 'chatModel',
		group: ['transform'],
		version: 1,
		description: 'Answers every prompt with one fixed text',
		defaults: { name: 'Test Chat Model' },
		inputs: [],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		properties: [{ displayName: 'Answer', name: 'answer', type: 'string', default: '' }],
	} as unknown as INodeTypeDescription;

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const answer = this.getNodeParameter('answer', itemIndex) as string;
		return await Promise.resolve({ response: new FakeListChatModel({ responses: [answer] }) });
	}
}
