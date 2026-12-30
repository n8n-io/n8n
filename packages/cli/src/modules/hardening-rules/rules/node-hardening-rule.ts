import type { INode } from 'n8n-workflow';
import { z } from 'zod';

import type {
	IHardeningStartupRule,
	HardeningRuleInfo,
	HardeningRuleScan,
} from '../hardening-rule.types';
import { scanForNodeType } from './node-type-scan';

export const nodeRuleScanResultSchema = z.object({
	/** `resolved`: no workflow needs the node. `kept`: some workflows still use it. */
	decision: z.enum(['resolved', 'kept']),
});

export type NodeRuleScanResult = z.infer<typeof nodeRuleScanResultSchema>;

/**
 * A rule about one risky node, or one version of it. When no workflow uses the node, n8n
 * disables it. When a workflow uses it, n8n keeps it but blocks adding or changing it.
 */
export abstract class NodeHardeningRule implements IHardeningStartupRule<NodeRuleScanResult> {
	abstract readonly nodeType: string;

	/** Set to target only this version. Must not be the default version of the node. */
	readonly version?: number;

	readonly scanResultSchema = nodeRuleScanResultSchema;

	abstract getMetadata(): HardeningRuleInfo;

	/**
	 * The node and its generated tool variants. Soft exclude applies to the variants too, so the
	 * rule counts the workflows that use the node only as an AI tool.
	 */
	get nodeTypes(): string[] {
		return [this.nodeType, `${this.nodeType}Tool`, `${this.nodeType}HitlTool`];
	}

	// A text match: the node type also matches its tool variants.
	get prefilterNodeTypes() {
		return [this.nodeType];
	}

	/** Whether a node in a workflow is the node that this rule is about. */
	matches(node: Pick<INode, 'type' | 'typeVersion'>): boolean {
		return (
			this.nodeTypes.includes(node.type) &&
			(this.version === undefined || node.typeVersion === this.version)
		);
	}

	startScan(): HardeningRuleScan<NodeRuleScanResult> {
		return scanForNodeType(this.nodeTypes, (node) => this.matches(node));
	}
}
