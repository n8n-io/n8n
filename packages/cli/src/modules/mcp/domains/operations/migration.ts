import {
	MIGRATION_REPORT_TARGET_VERSION,
	type BreakingChangeWorkflowIssue,
	type BreakingChangeWorkflowRuleResult,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { editorRead } from './access';
import { type Call, type Operation, OperationError } from '../../operation';

function enabled() {
	return (
		MIGRATION_REPORT_TARGET_VERSION !== null &&
		Container.get(ModuleRegistry).isActive('breaking-changes')
	);
}

async function services() {
	const version = MIGRATION_REPORT_TARGET_VERSION;
	if (!version) throw new OperationError('Migration reports are not available.');
	const api = await import('@/modules/breaking-changes/index.js');
	const { WorkflowFinderService } = await import('@/workflows/workflow-finder.service.js');
	return {
		version,
		api,
		finder: Container.get(WorkflowFinderService),
		sync: Container.get(api.MigrationFindingSyncService),
		query: Container.get(api.MigrationFindingQueryService),
	};
}

// Issue text and recommendations can contain configuration values or local paths.
function ruleDetails(rule: Omit<BreakingChangeWorkflowRuleResult, 'affectedWorkflows'>) {
	return {
		ruleId: rule.ruleId,
		ruleTitle: rule.ruleTitle,
		ruleDescription: rule.ruleDescription,
		ruleImpact: rule.ruleImpact,
		ruleDocumentationUrl: rule.ruleDocumentationUrl,
		migratable: rule.migratable,
	};
}

function issueDetails({ nodeId, level }: BreakingChangeWorkflowIssue) {
	return { nodeId, level };
}

async function overview({ user }: Call) {
	const { api, finder, sync, query, version } = await services();
	const scope = await api.resolveReportScope(user, finder);
	const complete = await sync.syncIfStale(version);
	const { report, totalWorkflows, totalAffectedWorkflows } = await query.getLightReport(
		version,
		scope,
	);
	return {
		complete,
		totalWorkflows,
		totalAffectedWorkflows,
		generatedAt: report.generatedAt,
		targetVersion: version,
		currentVersion: report.currentVersion,
		instanceResults: report.instanceResults.map((rule) => ({
			...ruleDetails(rule),
			issueCount: rule.instanceIssues.length,
		})),
		workflowResults: report.workflowResults.map((rule) => ({
			...ruleDetails(rule),
			nbAffectedWorkflows: rule.nbAffectedWorkflows,
			nbWontFixWorkflows: rule.nbWontFixWorkflows,
		})),
	};
}

const id = z.string().trim().min(1).max(128);
const page = {
	skip: z.int().min(0).default(0),
	take: z.int().min(1).max(100).default(25),
};
const selection = z.union([
	z.strictObject({ workflowId: id, ...page }),
	z.strictObject({ ruleId: id, ...page }),
]);

async function findings({ user }: Call, input: z.output<typeof selection>) {
	const { api, finder, sync, query, version } = await services();
	const { skip, take } = input;
	if ('workflowId' in input) {
		const { workflowId } = input;
		const editable = await finder.findWorkflowIdsWithScopeForUser([workflowId], user, [
			'workflow:update',
		]);
		if (!editable.has(workflowId)) throw new OperationError('Workflow not found.');
		const complete = await sync.syncIfStale(version);
		const rows = (await query.getWorkflowFindings(version, workflowId)) ?? [];
		return {
			complete,
			workflowId,
			count: rows.length,
			findings: rows.slice(skip, skip + take).map((row) => ({
				...ruleDetails(row),
				status: row.status,
				issues: row.issues.map(issueDetails),
			})),
		};
	}

	const { ruleId } = input;
	const rule = Container.get(api.RuleRegistry).getRule(ruleId);
	if (!rule || !api.isWorkflowLevelRule(rule) || rule.getMetadata().version !== version) {
		throw new OperationError('Workflow rule not found.');
	}
	const scope = await api.resolveReportScope(user, finder);
	const complete = await sync.syncIfStale(version);
	const result = await query.getRuleFindings(version, ruleId, scope);
	return {
		complete,
		...ruleDetails(result),
		count: result.affectedWorkflows.length,
		affectedWorkflows: result.affectedWorkflows.slice(skip, skip + take).map((row) => ({
			id: row.id,
			name: row.name,
			status: row.status,
			active: row.active,
			isArchived: row.isArchived,
			numberOfExecutions: row.numberOfExecutions,
			lastExecutedAt: row.lastExecutedAt,
			issues: row.issues.map(issueDetails),
		})),
	};
}

export function migrationActions(): Operation[] {
	return [
		editorRead('breakingChanges:list', enabled, {
			name: 'get_migration_report',
			description:
				'List upgrade rules and affected workflow counts for the current migration target. Only workflows you can edit are included. An incomplete scan can miss findings.',
			input: z.strictObject({}),
			run: overview,
		}),
		editorRead('breakingChanges:list', enabled, {
			name: 'get_migration_findings',
			description:
				'Get findings by workflowId or affected workflows by ruleId from get_migration_report. Supply exactly one ID. Results include triage status and affected node IDs.',
			input: selection,
			run: findings,
		}),
	];
}
