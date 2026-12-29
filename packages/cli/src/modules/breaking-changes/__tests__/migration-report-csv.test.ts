import type {
	BreakingChangeLightReportResult,
	BreakingChangeRuleDetailResult,
	BreakingChangeRuleDetailWorkflow,
} from '@n8n/api-types';

import {
	migrationReportCsvFilename,
	ruleFindingsCsvFilename,
	toMigrationReportCsv,
	toRuleFindingsCsv,
} from '../migration-report-csv';

type LightReport = BreakingChangeLightReportResult['report'];
type WorkflowRule = LightReport['workflowResults'][number];
type InstanceRule = LightReport['instanceResults'][number];

const HEADER =
	'target_version,current_version,synced_at,total_workflows,affected_workflows,affected_instance_rules,rule_kind,rule_id,rule_title,impact,impact_label,unresolved_workflows,wont_fix_workflows';

function workflowRule(overrides: Partial<WorkflowRule> = {}): WorkflowRule {
	return {
		ruleId: 'removed-nodes-v3',
		ruleTitle: 'Removed nodes',
		ruleDescription: 'Some nodes are gone.',
		ruleImpact: 'executionsFail',
		recommendations: [],
		migratable: false,
		nbAffectedWorkflows: 4,
		nbWontFixWorkflows: 1,
		...overrides,
	};
}

function instanceRule(overrides: Partial<InstanceRule> = {}): InstanceRule {
	return {
		ruleId: 'removed-env-var-v3',
		ruleTitle: 'Removed env var',
		ruleDescription: 'An env var is gone.',
		ruleImpact: 'upgradeBlocked',
		recommendations: [],
		migratable: false,
		instanceIssues: [],
		...overrides,
	};
}

function report(
	overrides: Partial<Omit<BreakingChangeLightReportResult, 'report'>> & {
		report?: Partial<LightReport>;
	} = {},
): BreakingChangeLightReportResult {
	return {
		totalWorkflows: 10,
		totalAffectedWorkflows: 5,
		shouldCache: false,
		...overrides,
		report: {
			generatedAt: new Date('2026-10-20T08:30:00.000Z'),
			targetVersion: 'v3',
			currentVersion: '2.10.0',
			instanceResults: [],
			workflowResults: [],
			...overrides.report,
		},
	};
}

describe('toMigrationReportCsv', () => {
	it('writes one row per workflow rule, with the instance totals repeated on each row', () => {
		const csv = toMigrationReportCsv(
			report({
				report: {
					workflowResults: [
						workflowRule(),
						workflowRule({
							ruleId: 'code-node-v3',
							ruleTitle: 'Code node',
							ruleImpact: 'behaviorChanges',
							nbAffectedWorkflows: 0,
							nbWontFixWorkflows: 2,
						}),
					],
				},
			}),
		);

		expect(csv.split('\r\n')).toEqual([
			HEADER,
			'v3,2.10.0,2026-10-20T08:30:00.000Z,10,5,0,workflow,removed-nodes-v3,Removed nodes,executionsFail,Executions will fail,4,1',
			'v3,2.10.0,2026-10-20T08:30:00.000Z,10,5,0,workflow,code-node-v3,Code node,behaviorChanges,Behavior changes,0,2',
			'',
		]);
	});

	it('writes an instance rule as a row without workflow counts, and counts it in the totals', () => {
		const csv = toMigrationReportCsv(
			report({ report: { instanceResults: [instanceRule()], workflowResults: [workflowRule()] } }),
		);

		expect(csv.split('\r\n')).toEqual([
			HEADER,
			'v3,2.10.0,2026-10-20T08:30:00.000Z,10,5,1,workflow,removed-nodes-v3,Removed nodes,executionsFail,Executions will fail,4,1',
			'v3,2.10.0,2026-10-20T08:30:00.000Z,10,5,1,instance,removed-env-var-v3,Removed env var,upgradeBlocked,Upgrade blocked,,',
			'',
		]);
	});

	it('writes one row with the totals and empty rule columns when no rule fired', () => {
		const csv = toMigrationReportCsv(report({ totalAffectedWorkflows: 0 }));

		expect(csv.split('\r\n')).toEqual([
			HEADER,
			'v3,2.10.0,2026-10-20T08:30:00.000Z,10,0,0,,,,,,,',
			'',
		]);
	});

	it('leaves synced_at empty before the first sync', () => {
		const csv = toMigrationReportCsv(report({ report: { generatedAt: undefined } }));

		expect(csv.split('\r\n')[1]).toBe('v3,2.10.0,,10,5,0,,,,,,,');
	});

	it('quotes a field that contains a comma, a quote, or a line break', () => {
		const csv = toMigrationReportCsv(
			report({
				report: {
					workflowResults: [
						workflowRule({ ruleTitle: 'Nodes, removed' }),
						workflowRule({ ruleId: 'quoted', ruleTitle: 'The "Code" node' }),
						workflowRule({ ruleId: 'multiline', ruleTitle: 'Line one\nline two' }),
					],
				},
			}),
		);

		const rows = csv.split('\r\n');
		expect(rows[1]).toContain(',"Nodes, removed",');
		expect(rows[2]).toContain(',"The ""Code"" node",');
		// A quoted line break does not end the record, so the row stays one line.
		expect(rows[3]).toBe(
			'v3,2.10.0,2026-10-20T08:30:00.000Z,10,5,0,workflow,multiline,"Line one\nline two",executionsFail,Executions will fail,4,1',
		);
	});

	it.each([
		{ impact: 'upgradeBlocked', label: 'Upgrade blocked' },
		{ impact: 'executionsFail', label: 'Executions will fail' },
		{ impact: 'executionsMightFail', label: 'Executions might fail' },
		{ impact: 'behaviorChanges', label: 'Behavior changes' },
		{ impact: 'capabilityRemoved', label: 'Capability removed' },
	] as const)(
		'writes the report label "$label" after the raw $impact impact',
		({ impact, label }) => {
			const csv = toMigrationReportCsv(
				report({
					report: {
						workflowResults: [workflowRule({ ruleImpact: impact })],
						instanceResults: [instanceRule({ ruleImpact: impact })],
					},
				}),
			);

			const rows = csv.split('\r\n');
			expect(rows[1]).toContain(`,${impact},${label},`);
			expect(rows[2]).toContain(`,${impact},${label},`);
		},
	);
});

describe('migrationReportCsvFilename', () => {
	it('names the file after the target version and the day of the export', () => {
		expect(migrationReportCsvFilename('v3', new Date('2026-10-20T23:59:59.000Z'))).toBe(
			'migration-report-v3-2026-10-20.csv',
		);
	});
});

describe('toRuleFindingsCsv', () => {
	function detailWorkflow(
		overrides: Partial<BreakingChangeRuleDetailWorkflow> = {},
	): BreakingChangeRuleDetailWorkflow {
		return {
			id: 'wf-1',
			name: 'Lead sync',
			active: true,
			isArchived: false,
			numberOfExecutions: 248,
			lastUpdatedAt: new Date('2026-06-01T00:00:00.000Z'),
			lastExecutedAt: new Date('2026-11-30T12:00:00.000Z'),
			issues: [
				{ title: 'Removed mode', description: '', level: 'error', nodeName: 'AI Agent' },
				{ title: 'Removed mode', description: '', level: 'error', nodeName: 'Draft reply' },
				{ title: 'Other issue', description: '', level: 'warning', nodeName: 'AI Agent' },
			],
			owner: {
				id: 'user-1',
				firstName: 'Ada',
				lastName: 'Lovelace',
				email: 'ada@example.com',
				source: 'assigned',
			},
			homeProjectName: 'Sales',
			homeProjectType: 'team',
			status: 'notified',
			notifiedAt: new Date('2026-12-01T09:00:00.000Z'),
			...overrides,
		};
	}

	function detail(
		affectedWorkflows: BreakingChangeRuleDetailWorkflow[],
	): BreakingChangeRuleDetailResult {
		return {
			ruleId: 'ai-agent-modes-v3',
			ruleTitle: 'Deprecated AI Agent modes removed',
			ruleDescription: '',
			ruleImpact: 'executionsFail',
			recommendations: [],
			migratable: false,
			assistantAction: 'none',
			affectedWorkflows,
		};
	}

	it('writes one row per affected workflow with its migration owner', () => {
		const csv = toRuleFindingsCsv(detail([detailWorkflow()]));

		expect(csv.split('\r\n')).toEqual([
			'rule_id,rule_title,workflow_id,workflow_name,project,archived,nodes_affected,executions,last_executed_at,migration_owner_name,migration_owner_email,migration_owner_source,state,notified_at',
			'ai-agent-modes-v3,Deprecated AI Agent modes removed,wf-1,Lead sync,Sales,no,AI Agent; Draft reply,248,2026-11-30T12:00:00.000Z,Ada Lovelace,ada@example.com,assigned,Notified,2026-12-01T09:00:00.000Z',
			'',
		]);
	});

	it('leaves the owner, run and notification fields blank when they are unknown', () => {
		const csv = toRuleFindingsCsv(
			detail([
				detailWorkflow({
					owner: undefined,
					lastExecutedAt: undefined,
					notifiedAt: undefined,
					numberOfExecutions: 0,
					isArchived: true,
					status: 'wont_fix',
				}),
			]),
		);

		expect(csv.split('\r\n')[1]).toBe(
			"ai-agent-modes-v3,Deprecated AI Agent modes removed,wf-1,Lead sync,Sales,yes,AI Agent; Draft reply,0,,,,,Won't fix,",
		);
	});

	it('writes the name of an owner without an email, such as a service account', () => {
		const csv = toRuleFindingsCsv(
			detail([
				detailWorkflow({
					owner: {
						id: 'sa-1',
						firstName: 'Deploy bot',
						lastName: null,
						email: null,
						source: 'suggested',
					},
				}),
			]),
		);

		expect(csv.split('\r\n')[1]).toContain(',Deploy bot,,suggested,');
	});

	it('writes the same project label as the table: Personal, or blank without a project', () => {
		const csv = toRuleFindingsCsv(
			detail([
				detailWorkflow({
					id: 'wf-1',
					homeProjectName: 'Ada Lovelace <ada@example.com>',
					homeProjectType: 'personal',
				}),
				detailWorkflow({ id: 'wf-2', homeProjectName: undefined, homeProjectType: undefined }),
			]),
		);

		const rows = csv.split('\r\n');
		expect(rows[1]).toContain(',wf-1,Lead sync,Personal,');
		expect(rows[2]).toContain(',wf-2,Lead sync,,');
	});

	it('writes only the header when no workflow is affected', () => {
		expect(toRuleFindingsCsv(detail([])).split('\r\n')).toHaveLength(2);
	});

	it.each(['=', '+', '-', '@', '\t', '\r'])(
		'prefixes a workflow name that starts with %j, which a spreadsheet reads as a formula',
		(prefix) => {
			const csv = toRuleFindingsCsv(detail([detailWorkflow({ name: `${prefix}1+1` })]));

			expect(csv).toContain(`'${prefix}1+1`);
		},
	);

	it('quotes a workflow name with a comma and prefixes one a spreadsheet reads as a formula', () => {
		const csv = toRuleFindingsCsv(
			detail([
				detailWorkflow({ id: 'wf-1', name: 'Sync, then notify' }),
				detailWorkflow({ id: 'wf-2', name: '=HYPERLINK("x")' }),
			]),
		);

		const rows = csv.split('\r\n');
		expect(rows[1]).toContain(',"Sync, then notify",');
		expect(rows[2]).toContain(',"\'=HYPERLINK(""x"")",');
	});
});

describe('ruleFindingsCsvFilename', () => {
	it('names the file after the rule and the day of the export', () => {
		expect(ruleFindingsCsvFilename('ai-agent-modes-v3', new Date('2026-12-04T23:59:59.000Z'))).toBe(
			'migration-report-ai-agent-modes-v3-2026-12-04.csv',
		);
	});
});
