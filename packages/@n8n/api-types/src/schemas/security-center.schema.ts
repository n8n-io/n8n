export const SECURITY_RULE_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type SecurityRuleSeverity = (typeof SECURITY_RULE_SEVERITIES)[number];

/**
 * - `pending`: the rule has not run yet, for example because its last run failed.
 * - `resolvedAutomatically`: the startup run found nothing to fix. A node rule then disables its node.
 * - `actionRecommended`: the item needs a fix. For a node rule, workflows use the node, so n8n blocks changes to it.
 * - `resolvedByOwner`: an owner ran the fix.
 * - `keptByNodesInclude`: the admin lists the node of the rule in `NODES_INCLUDE`, so n8n keeps it
 *   available and does not apply the rule.
 */
export type SecurityRuleItemState =
	| 'pending'
	| 'resolvedAutomatically'
	| 'actionRecommended'
	| 'resolvedByOwner'
	| 'keptByNodesInclude';

/** `workflow`: the rule checks the workflows. `instance`: the rule checks the instance itself. */
export type SecurityRuleScope = 'workflow' | 'instance';

export type SecurityCenterRuleSummary = {
	ruleId: string;
	scope: SecurityRuleScope;
	title: string;
	description: string;
	severity: SecurityRuleSeverity;
	documentationUrl?: string;
	state: SecurityRuleItemState;
	/** From the startup run. The rule view scans again. */
	affectedWorkflowCount: number;
	/** ISO date of the startup run. Absent while `pending`. */
	ranAt?: string;
	/** ISO date of the fix. Absent before the fix. */
	fixedAt?: string;
};

export type SecurityCenterOverview = {
	rules: SecurityCenterRuleSummary[];
	/** ISO date of the latest scan: the startup run or a refresh. Absent before the first scan. */
	lastScannedAt?: string;
};

export type SecurityCenterAffectedWorkflow = {
	id: string;
	name: string;
	/** Whether the workflow is published. */
	active: boolean;
	isArchived: boolean;
	numberOfExecutions: number;
	/** ISO date. */
	lastExecutedAt?: string;
	/** ISO date. */
	lastUpdatedAt: string;
	homeProjectId?: string;
	homeProjectName?: string;
};

export type SecurityCenterRuleDetail = SecurityCenterRuleSummary & {
	affectedWorkflows: SecurityCenterAffectedWorkflow[];
	/** `true` when the fresh scan failed. The list is then empty and the fix is absent. */
	scanFailed: boolean;
	/** What the fix does. Absent when the rule has no fix in its current state. */
	fix?: {
		description: string;
		/** Whether the fix unpublishes the published workflows. The confirmation then lists only those. */
		unpublishesWorkflows: boolean;
	};
};

export type SecurityCenterFixResult = {
	/** `false` when the fix failed for a workflow, so it stopped before it changed the decision. */
	fixed: boolean;
	/** The workflows that the fix changed, for example unpublished. */
	fixedWorkflowIds: string[];
	failedWorkflowIds: string[];
};

/** A rule text that the instance shows as a banner until an admin closes it. */
export type SecurityRuleBanner = {
	ruleId: string;
	text: string;
	severity: SecurityRuleSeverity;
};

/** The name that the banner of a security rule has in `ui.banners.dismissed`. */
export const securityRuleBannerName = (ruleId: string) => `security-rule-${ruleId}` as const;
