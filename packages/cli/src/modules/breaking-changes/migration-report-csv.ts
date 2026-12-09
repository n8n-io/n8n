import type {
	BreakingChangeLightReportResult,
	BreakingChangeRuleDetailResult,
	BreakingChangeRuleImpact,
	BreakingChangeVersion,
	BreakingChangeWorkflowOwner,
	MigrationFindingListedStatus,
} from '@n8n/api-types';

/**
 * One flat table: one row per rule that fired, with the instance totals
 * repeated on every row so the file loads into a spreadsheet as is.
 */
const COLUMNS = [
	'target_version',
	'current_version',
	'synced_at',
	'total_workflows',
	'affected_workflows',
	'affected_instance_rules',
	'rule_kind',
	'rule_id',
	'rule_title',
	'impact',
	'impact_label',
	// Open and notified findings: a notification does not resolve a finding.
	'unresolved_workflows',
	'wont_fix_workflows',
] as const;

// The same labels as the impact badge in the editor (`settings.migrationReport.impact.*`).
// The backend has no i18n, so a spreadsheet reads the English label.
const IMPACT_LABELS: Record<BreakingChangeRuleImpact, string> = {
	upgradeBlocked: 'Upgrade blocked',
	executionsFail: 'Executions will fail',
	executionsMightFail: 'Executions might fail',
	behaviorChanges: 'Behavior changes',
	capabilityRemoved: 'Capability removed',
};

export type CsvValue = string | number | undefined;

/**
 * RFC 4180: a field with a comma, a quote, or a line break is quoted, and quotes are doubled.
 * Text that a spreadsheet reads as a formula, such as a workflow name, gets a leading quote.
 */
function toCsvField(value: CsvValue): string {
	if (value === undefined) return '';
	const text =
		typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsvLine(values: readonly CsvValue[]): string {
	return values.map(toCsvField).join(',');
}

/** The report overview as CSV text. */
export function toMigrationReportCsv(result: BreakingChangeLightReportResult): string {
	const { report } = result;
	const totals: CsvValue[] = [
		report.targetVersion,
		report.currentVersion,
		report.generatedAt ? new Date(report.generatedAt).toISOString() : undefined,
		result.totalWorkflows,
		result.totalAffectedWorkflows,
		report.instanceResults.length,
	];

	const ruleRows: CsvValue[][] = [
		...report.workflowResults.map((rule) => [
			...totals,
			'workflow',
			rule.ruleId,
			rule.ruleTitle,
			rule.ruleImpact,
			IMPACT_LABELS[rule.ruleImpact],
			rule.nbAffectedWorkflows,
			rule.nbWontFixWorkflows,
		]),
		...report.instanceResults.map((rule) => [
			...totals,
			'instance',
			rule.ruleId,
			rule.ruleTitle,
			rule.ruleImpact,
			IMPACT_LABELS[rule.ruleImpact],
			undefined,
			undefined,
		]),
	];
	// The totals still reach the reader when no rule fired.
	const emptyRuleColumns = new Array<undefined>(COLUMNS.length - totals.length).fill(undefined);
	const rows = ruleRows.length > 0 ? ruleRows : [[...totals, ...emptyRuleColumns]];

	return [COLUMNS, ...rows].map(toCsvLine).join('\r\n') + '\r\n';
}

/** The download name: the target version and the day of the export, in UTC. */
export function migrationReportCsvFilename(
	targetVersion: BreakingChangeVersion,
	now: Date,
): string {
	const day = now.toISOString().slice(0, 10);
	return `migration-report-${targetVersion}-${day}.csv`;
}

const RULE_FINDINGS_COLUMNS = [
	'rule_id',
	'rule_title',
	'workflow_id',
	'workflow_name',
	'project',
	'archived',
	'nodes_affected',
	'executions',
	'last_executed_at',
	'migration_owner_name',
	'migration_owner_email',
	'migration_owner_source',
	'state',
	'notified_at',
] as const;

// The same labels as the state select in the editor (`settings.migrationReport.detail.state.*`).
const STATE_LABELS: Record<MigrationFindingListedStatus, string> = {
	open: 'Open',
	notified: 'Notified',
	fixed_unpublished: 'Fixed, unpublished',
	wont_fix: "Won't fix",
};

function ownerName(owner: BreakingChangeWorkflowOwner | undefined): string | undefined {
	const name = [owner?.firstName, owner?.lastName].filter(Boolean).join(' ');
	return name || undefined;
}

/**
 * The rule detail table as CSV text: one row per affected workflow, with its
 * migration owner, so an admin can contact each owner from another system.
 */
export function toRuleFindingsCsv(result: BreakingChangeRuleDetailResult): string {
	const rows: CsvValue[][] = result.affectedWorkflows.map((workflow) => [
		result.ruleId,
		result.ruleTitle,
		workflow.id,
		workflow.name,
		// The same label as the table. The owner columns say whose personal project it is.
		workflow.homeProjectType === 'personal' ? 'Personal' : workflow.homeProjectName,
		workflow.isArchived ? 'yes' : 'no',
		[...new Set(workflow.issues.flatMap((issue) => issue.nodeName ?? []))].join('; '),
		workflow.numberOfExecutions,
		workflow.lastExecutedAt?.toISOString(),
		ownerName(workflow.owner),
		workflow.owner?.email ?? undefined,
		workflow.owner?.source,
		STATE_LABELS[workflow.status],
		workflow.notifiedAt?.toISOString(),
	]);
	return [RULE_FINDINGS_COLUMNS, ...rows].map(toCsvLine).join('\r\n') + '\r\n';
}

/** The download name of one rule's findings: the rule id and the day of the export, in UTC. */
export function ruleFindingsCsvFilename(ruleId: string, now: Date): string {
	return `migration-report-${ruleId}-${now.toISOString().slice(0, 10)}.csv`;
}
