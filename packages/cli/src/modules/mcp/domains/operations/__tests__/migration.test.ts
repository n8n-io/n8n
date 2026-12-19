import type { BreakingChangeRuleDetailResult, BreakingChangeVersion } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';

import { operationalActions } from '..';
import { type Call, OperationError } from '../../../operation';

import {
	MigrationFindingQueryService,
	MigrationFindingSyncService,
	RuleRegistry,
} from '@/modules/breaking-changes';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

const report = vi.hoisted(() => ({ version: 'v3' as BreakingChangeVersion | null }));
vi.mock('@n8n/api-types', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/api-types')>()),
	get MIGRATION_REPORT_TARGET_VERSION() {
		return report.version;
	},
}));
vi.mock('@/workflows/workflow-finder.service', () => ({ WorkflowFinderService: class {} }));

describe('Migration reads', () => {
	const modules = mockInstance(ModuleRegistry);
	const finder = mockInstance(WorkflowFinderService);
	const query = mockInstance(MigrationFindingQueryService);
	const sync = mockInstance(MigrationFindingSyncService);
	const registry = mockInstance(RuleRegistry);
	const reader: Call = {
		user: mock<Call['user']>({ role: { scopes: [{ slug: 'breakingChanges:list' }] } }),
		ctx: {},
		scopes: [],
		signal: new AbortController().signal,
	};

	async function run(name: string, input = {}) {
		const action = operationalActions().find((entry) => entry.name === name);
		if (!action) throw new Error(`Missing operation: ${name}`);
		return await action.invoke(reader, input);
	}

	beforeEach(() => {
		report.version = 'v3';
		modules.isActive.mockReturnValue(true);
		sync.syncIfStale.mockResolvedValue(true);
		finder.findAllWorkflowIdsForUser.mockResolvedValue(['editable']);
	});

	it.each(['module', 'target'])('requires an active %s', async (missing) => {
		if (missing === 'module') modules.isActive.mockReturnValue(false);
		if (missing === 'target') report.version = null;
		await expect(run('get_migration_report')).rejects.toThrow(OperationError);
	});

	it('limits the report to editable workflows and marks partial scans', async () => {
		sync.syncIfStale.mockResolvedValue(false);
		query.getLightReport.mockResolvedValue({
			report: {
				targetVersion: 'v3',
				currentVersion: '2.0.0',
				instanceResults: [],
				workflowResults: [],
			},
			totalWorkflows: 1,
			totalAffectedWorkflows: 0,
			shouldCache: false,
		});
		const result = await run('get_migration_report');
		expect(result).toMatchObject({ complete: false, totalWorkflows: 1 });
		expect(finder.findAllWorkflowIdsForUser).toHaveBeenCalledWith(reader.user, ['workflow:update']);
		expect(query.getLightReport).toHaveBeenCalledWith('v3', {
			kind: 'workflows',
			workflowIds: ['editable'],
		});
	});

	it('rejects a workflow outside the editable set', async () => {
		finder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
		await expect(run('get_migration_findings', { workflowId: 'outside' })).rejects.toThrow(
			'Workflow not found',
		);
	});

	it('returns the selected workflow findings without issue text', async () => {
		finder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['editable']));
		query.getWorkflowFindings.mockResolvedValue([
			{
				ruleId: 'change',
				ruleTitle: 'Change',
				ruleDescription: 'Review',
				ruleImpact: 'behaviorChanges',
				migratable: false,
				recommendations: [],
				status: 'open',
				issues: [{ title: 'Issue', description: 'details', nodeId: 'node', level: 'warning' }],
			},
		]);
		const result = await run('get_migration_findings', { workflowId: 'editable' });
		expect(result).toMatchObject({
			findings: [{ ruleId: 'change', status: 'open', issues: [{ nodeId: 'node' }] }],
		});
		expect(result).not.toHaveProperty('findings.0.issues.0.description');
	});

	it('returns one page of scoped rule findings without owner data', async () => {
		type Rule = NonNullable<ReturnType<RuleRegistry['getRule']>>;
		const rule = mock<Rule>({ detectWorkflow: vi.fn() });
		rule.getMetadata.mockReturnValue(mock({ version: 'v3' }));
		registry.getRule.mockReturnValue(rule);
		query.getRuleFindings.mockResolvedValue(
			mock<BreakingChangeRuleDetailResult>({
				ruleId: 'change',
				affectedWorkflows: [
					{ id: 'first', issues: [] },
					{ id: 'second', issues: [], status: 'open', owner: { email: 'user@example.org' } },
				],
			}),
		);
		finder.findAllWorkflowIdsForUser.mockResolvedValue(['first', 'second']);
		const result = await run('get_migration_findings', { ruleId: 'change', skip: 1, take: 1 });
		expect(query.getRuleFindings).toHaveBeenCalledWith('v3', 'change', {
			kind: 'workflows',
			workflowIds: ['first', 'second'],
		});
		expect(result).toMatchObject({
			count: 2,
			affectedWorkflows: [{ id: 'second', status: 'open' }],
		});
		expect(result).not.toHaveProperty('affectedWorkflows.0.owner');
	});
});
