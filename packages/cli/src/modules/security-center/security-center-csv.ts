import type {
	SecurityCenterOverview,
	SecurityRuleItemState,
	SecurityRuleSeverity,
} from '@n8n/api-types';

import { toCsv } from '@n8n/utils/csv/to-csv';

/** One row per listed rule, with the scan date repeated, so the file loads into a spreadsheet as is. */
const COLUMNS = [
	'scanned_at',
	'rule_scope',
	'rule_id',
	'rule_title',
	'severity',
	'state',
	'affected_workflows',
] as const;

// The same labels as the editor (`settings.securityCenter.severity.*` and `.state.*`).
// The backend has no i18n, so a spreadsheet reads the English label.
const SEVERITY_LABELS: Record<SecurityRuleSeverity, string> = {
	critical: 'Critical',
	high: 'High',
	medium: 'Medium',
	low: 'Low',
};

const STATE_LABELS: Record<SecurityRuleItemState, string> = {
	pending: 'Pending',
	resolvedAutomatically: 'Resolved automatically',
	actionRecommended: 'Action recommended',
	resolvedByOwner: 'Resolved by owner',
	keptByOverride: 'Allowed by OVERRIDE_SOFT_EXCLUDE',
};

/** The overview as CSV text. */
export function toSecurityCenterCsv({ rules, lastScannedAt }: SecurityCenterOverview): string {
	const rows = rules.map((rule) => [
		lastScannedAt,
		rule.scope,
		rule.ruleId,
		rule.title,
		SEVERITY_LABELS[rule.severity],
		STATE_LABELS[rule.state],
		// An instance rule has no affected workflows.
		rule.scope === 'workflow' ? rule.affectedWorkflowCount : undefined,
	]);
	return toCsv([COLUMNS, ...rows]);
}

/** The download name: the day of the export, in UTC. */
export function securityCenterCsvFilename(now: Date): string {
	return `security-center-${now.toISOString().slice(0, 10)}.csv`;
}
