import type { SecurityRuleScope, SecurityRuleSeverity } from '@n8n/api-types';
import type { User } from '@n8n/db';
import type { INode } from 'n8n-workflow';

import type { SecurityRuleDecision } from './database/entities/security-rule-state.entity';
import type { ScannedWorkflowInfo } from './security-rule-scanner';

export interface SecurityRuleInfo {
	/** Stable. A rule whose logic or text changes gets a new id, so it runs once more. */
	id: string;
	title: string;
	/** The text that the Security Center, and the banner, show. */
	description: string;
	severity: SecurityRuleSeverity;
	/**
	 * Defaults to `workflow`. An `instance` rule checks the instance, not the workflows: the scan
	 * gives it no workflow, and it reports no affected workflow.
	 */
	scope?: SecurityRuleScope;
	documentationUrl?: string;
	/** Also show the rule as an instance banner while its item needs action, until an admin closes it. */
	showBanner?: boolean;
	/**
	 * The banner text. The banner shows only while workflows use the node, so it can say so.
	 * Defaults to `description`, which must also fit an item where n8n disabled the node.
	 */
	bannerText?: string;
}

export interface SecurityRuleResult {
	decision: SecurityRuleDecision;
	affectedWorkflowIds: string[];
}

/** The state of one rule during one scan. A new scan gets a new one, so scans cannot mix. */
export interface SecurityRuleScan {
	/** Called for each scanned workflow version: the draft, and the published version if it differs. */
	inspectWorkflow(workflowId: string, nodesGroupedByType: Map<string, INode[]>): void;
	produceResult(): SecurityRuleResult;
}

export interface SecurityRuleFixOutcome {
	fixedWorkflowIds: string[];
	failedWorkflowIds: string[];
}

/** What the **Fix** action of a rule does. A rule without one offers no Fix. */
export interface ISecurityRuleFix {
	/** The text of the "How to fix" panel and of the confirmation. */
	readonly description: string;
	/** Whether the fix unpublishes the published workflows. The confirmation then lists only those. */
	readonly unpublishesWorkflows: boolean;
	/**
	 * Changes the workflows of a fresh scan. When a workflow fails, the item keeps its decision and
	 * the user can try again.
	 */
	apply(affected: ScannedWorkflowInfo[], user: User): Promise<SecurityRuleFixOutcome>;
}

export function isInstanceRule(rule: ISecurityStartupRule): boolean {
	return rule.getMetadata().scope === 'instance';
}

/** A rule with `run: 'on_startup'`. It never reads workflows itself: the shared scan feeds it. */
export interface ISecurityStartupRule {
	getMetadata(): SecurityRuleInfo;
	/**
	 * Node types this rule looks for. The scan uses them for the SQL prefilter.
	 * `undefined` means that the rule must see every workflow. An `instance` rule ignores it.
	 */
	readonly prefilterNodeTypes?: string[];
	startScan(): SecurityRuleScan;
	/** The Fix action. Offered only while the item needs action. */
	readonly fix?: ISecurityRuleFix;
}
