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
			node.type === this.nodeType &&
			(this.version === undefined || node.typeVersion === this.version)
		);
	}

	startScan(): SecurityRuleScan {
		return scanForNodeType(this.nodeType, (node) => this.matches(node));
	}
}
