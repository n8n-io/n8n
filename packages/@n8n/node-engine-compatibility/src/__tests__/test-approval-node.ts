import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, WAIT_INDEFINITELY } from 'n8n-workflow';

/** Core finds an approval (HITL) node by the `HitlTool` suffix of its type. */
export const TEST_APPROVAL_NODE_TYPE = 'n8n-nodes-base.testApprovalHitlTool';

/** What a real approval node sends to the user: the tool call and the two buttons. */
export interface ApprovalRequest {
	nodeName: string;
	input: IDataObject;
	approveUrl: string;
	denyUrl: string;
}

/** The approval requests of the current test, in send order. Clear it after each test. */
export const approvalRequests: ApprovalRequest[] = [];

/**
 * A send-and-wait approval node, as the CLI generates it from a node with a
 * send-and-wait operation (`convertNodeToHitlTool`). This package cannot load
 * the generated variants. The node records the signed resume URLs in place of
 * the message, and waits until a resume request comes.
 */
export class TestApprovalNode implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Test Approval',
		name: 'testApprovalHitlTool',
		group: ['transform'],
		version: 1,
		description: 'Records the approve and deny URLs and waits for one of them',
		defaults: { name: 'Test Approval' },
		inputs: [{ type: NodeConnectionTypes.AiTool, displayName: 'Tool', required: true }],
		outputs: [{ type: NodeConnectionTypes.AiTool, displayName: 'Human review' }],
		properties: [],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		approvalRequests.push({
			nodeName: this.getNode().name,
			input: items[0]?.json ?? {},
			approveUrl: this.getSignedResumeUrl({ approved: 'true' }),
			denyUrl: this.getSignedResumeUrl({ approved: 'false' }),
		});
		await this.putExecutionToWait(WAIT_INDEFINITELY);
		return [items];
	}
}
