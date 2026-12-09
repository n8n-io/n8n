import {
	NodeConnectionTypes,
	type EngineRequest,
	type EngineResponse,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

export class TestSubNodeCaller implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Sub-node Caller Test Node',
		name: 'subNodeCallerTestNode',
		group: ['transform'],
		version: 1,
		description: 'Test node that calls the sub-node on its tool input',
		defaults: { name: 'Caller' },
		inputs: [NodeConnectionTypes.Main, NodeConnectionTypes.AiTool],
		outputs: [NodeConnectionTypes.Main],
		properties: [],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		await this.getInputConnectionData(NodeConnectionTypes.AiTool, 0);

		return [this.getInputData()];
	}
}

export class TestEngineRequestCaller implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Engine Request Caller Test Node',
		name: 'engineRequestCallerTestNode',
		group: ['transform'],
		version: 1,
		description: 'Test node that runs the sub-node on its tool input as an engine request',
		defaults: { name: 'Caller' },
		inputs: [NodeConnectionTypes.Main, NodeConnectionTypes.AiTool],
		outputs: [NodeConnectionTypes.Main],
		properties: [],
	};

	async execute(
		this: IExecuteFunctions,
		response?: EngineResponse,
	): Promise<INodeExecutionData[][] | EngineRequest> {
		if (response?.actionResponses.length) return [this.getInputData()];

		return {
			actions: [
				{
					actionType: 'ExecutionNodeAction',
					nodeName: 'Sub-node',
					input: {},
					type: NodeConnectionTypes.AiTool,
					id: 'call-1',
					metadata: {},
				},
			],
			metadata: {},
		};
	}
}

export class TestSubNode implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Sub-node Test Node',
		name: 'subNodeTestNode',
		group: ['transform'],
		version: 1,
		description: 'Test sub-node that logs its run like a real AI sub-node',
		defaults: { name: 'Sub-node' },
		inputs: [],
		outputs: [NodeConnectionTypes.AiTool],
		properties: [],
	};

	async supplyData(this: ISupplyDataFunctions): Promise<SupplyData> {
		const { index } = this.addInputData(NodeConnectionTypes.AiTool, [[{ json: {} }]]);
		this.addOutputData(NodeConnectionTypes.AiTool, index, [[{ json: {} }]]);

		return { response: {} };
	}

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return [this.getInputData()];
	}
}
