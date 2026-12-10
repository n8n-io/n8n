import { Container } from '@n8n/di';
import type { INode } from 'n8n-workflow';

import type {
	ISecurityRuleFix,
	ISecurityStartupRule,
	SecurityRuleInfo,
	SecurityRuleScan,
} from '../security-rule.types';
import { scanForNodeType } from './node-type-scan';
import { UnpublishWorkflowsFix } from './unpublish-workflows.fix';

/**
 * A rule about one risky node, or one version of it. When no workflow uses the node, n8n
 * disables it. When a workflow uses it, n8n blocks changes to it until an owner runs the fix.
 */
export abstract class NodeSecurityRule implements ISecurityStartupRule {
	abstract readonly nodeType: string;

	/** Set to target only this version. Must not be the default version of the node. */
	readonly version?: number;

	abstract getMetadata(): SecurityRuleInfo;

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

	// Resolved through the container: the subclasses declare no constructor to pass it through.
	get fix(): ISecurityRuleFix {
		return Container.get(UnpublishWorkflowsFix);
	}

	/** Whether a node in a workflow is the node that this rule is about. */
	matches(node: Pick<INode, 'type' | 'typeVersion'>): boolean {
		return (
			this.nodeTypes.includes(node.type) &&
			(this.version === undefined || node.typeVersion === this.version)
		);
	}

	startScan(): SecurityRuleScan {
		return scanForNodeType(this.nodeTypes, (node) => this.matches(node));
	}
}
