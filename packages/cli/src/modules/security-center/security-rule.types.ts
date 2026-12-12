import type { INode } from 'n8n-workflow';

import type { SecurityRuleDecision } from './database/entities/security-rule-state.entity';

export interface SecurityRuleInfo {
	/** Stable. A rule whose logic changes gets a new id, so it runs once more. */
	id: string;
	/** Why n8n disables or blocks the node. Users see it when they try to add or change it. */
	description: string;
}

/** The state of one rule during one scan. A new scan gets a new one, so scans cannot mix. */
export interface SecurityRuleScan {
	/** Called for each scanned workflow version: the draft, and the published version if it differs. */
	inspectWorkflow(workflowId: string, nodesGroupedByType: Map<string, INode[]>): void;
	produceResult(): SecurityRuleDecision;
}

/** A rule that runs once, at the first startup of a main. It never reads workflows itself. */
export interface ISecurityStartupRule {
	getMetadata(): SecurityRuleInfo;
	/**
	 * Node types this rule looks for. The scan uses them for the SQL prefilter.
	 * `undefined` means that the rule must see every workflow.
	 */
	readonly prefilterNodeTypes?: string[];
	startScan(): SecurityRuleScan;
}
