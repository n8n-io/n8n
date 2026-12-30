import type { BreakingChangeRuleDetailWorkflow } from '@n8n/api-types';
import {
	countActiveFilters,
	countQuickFilters,
	DEFAULT_WORKFLOW_FILTERS,
	filterWorkflows,
	matchesWorkflowFilters,
	type WorkflowFilters,
} from './workflowFilters';
import { daysAgo, now, owner, workflowRow as workflow } from './__tests__/workflowRow';

const matches = (item: BreakingChangeRuleDetailWorkflow, filters: Partial<WorkflowFilters>) =>
	matchesWorkflowFilters(item, { ...DEFAULT_WORKFLOW_FILTERS, ...filters }, now);

describe('workflowFilters', () => {
	it('should match every workflow with the default filters', () => {
		expect(matches(workflow({ lastExecutedAt: undefined }), {})).toBe(true);
	});

	it.each([
		['under30Days', 29, true],
		['under30Days', 31, false],
		['under6Months', 150, true],
		['under6Months', 200, false],
		['over12Months', 400, true],
		['over12Months', 300, false],
	] as const)('should filter the last run by %s (%i days ago: %s)', (lastRun, days, expected) => {
		expect(matches(workflow({ lastExecutedAt: daysAgo(days) }), { lastRun })).toBe(expected);
	});

	it('should match a workflow that never ran only with any last run', () => {
		const neverRan = workflow({ lastExecutedAt: undefined });
		expect(matches(neverRan, { lastRun: 'over12Months' })).toBe(false);
		expect(matches(neverRan, { lastRun: 'under30Days' })).toBe(false);
	});

	it('should filter the last update', () => {
		const stale = workflow({ lastUpdatedAt: daysAgo(400) });
		expect(matches(stale, { lastUpdated: 'over12Months' })).toBe(true);
		expect(matches(stale, { lastUpdated: 'under30Days' })).toBe(false);
	});

	it.each([
		['none', 0, true],
		['none', 1, false],
		['under100', 99, true],
		['under100', 100, false],
		['over1000', 1001, true],
		['over1000', 1000, false],
	] as const)('should filter the executions by %s (%i: %s)', (executions, count, expected) => {
		expect(matches(workflow({ numberOfExecutions: count }), { executions })).toBe(expected);
	});

	it('should filter the publish state', () => {
		expect(matches(workflow({ active: true }), { published: 'published' })).toBe(true);
		expect(matches(workflow({ active: true }), { published: 'notPublished' })).toBe(false);
		expect(matches(workflow({ active: false }), { published: 'notPublished' })).toBe(true);
	});

	it('should filter the owner by id or by no owner', () => {
		const owner = {
			id: 'user-1',
			firstName: 'Ada',
			lastName: null,
			email: null,
			source: 'assigned' as const,
		};
		expect(matches(workflow({ owner }), { owner: 'user-1' })).toBe(true);
		expect(matches(workflow({ owner }), { owner: 'user-2' })).toBe(false);
		expect(matches(workflow({ owner }), { owner: 'unassigned' })).toBe(false);
		expect(matches(workflow(), { owner: 'unassigned' })).toBe(true);
	});

	it('should filter the project by team project id or by all personal projects', () => {
		const team = workflow({ homeProjectId: 'project-1', homeProjectType: 'team' });
		const personal = workflow({ homeProjectId: 'project-2', homeProjectType: 'personal' });
		expect(matches(team, { project: 'project-1' })).toBe(true);
		expect(matches(team, { project: 'project-3' })).toBe(false);
		expect(matches(team, { project: 'personal' })).toBe(false);
		expect(matches(personal, { project: 'personal' })).toBe(true);
	});

	it('should filter the state that the page shows', () => {
		expect(matches(workflow({ status: 'open' }), { state: 'open' })).toBe(true);
		expect(matches(workflow({ status: 'open' }), { state: 'wont_fix' })).toBe(false);
		expect(matches(workflow({ status: 'wont_fix' }), { state: 'wont_fix' })).toBe(true);
		expect(matches(workflow({ status: 'notified' }), { state: 'open' })).toBe(true);
		expect(matches(workflow({ status: 'notified' }), { state: 'wont_fix' })).toBe(false);
		expect(matches(workflow({ status: 'fixed_unpublished' }), { state: 'open' })).toBe(true);
		expect(matches(workflow({ status: 'fixed_unpublished' }), { state: 'wont_fix' })).toBe(false);
		// A migrated row keeps its status, but the page shows it as migrated.
		expect(
			matchesWorkflowFilters(
				workflow({ status: 'open' }),
				{ ...DEFAULT_WORKFLOW_FILTERS, state: 'open' },
				now,
				'migrated',
			),
		).toBe(false);
	});

	it('should hide archived workflows unless the filter shows them', () => {
		const archived = workflow({ isArchived: true });
		expect(matches(archived, {})).toBe(false);
		expect(matches(archived, { showArchived: true })).toBe(true);
		expect(matches(workflow(), {})).toBe(true);
		expect(matches(workflow(), { showArchived: true })).toBe(true);
		expect(countActiveFilters({ ...DEFAULT_WORKFLOW_FILTERS, showArchived: true })).toBe(1);
	});

	it('should count the filters that differ from the default', () => {
		expect(countActiveFilters(DEFAULT_WORKFLOW_FILTERS)).toBe(0);
		expect(
			countActiveFilters({ ...DEFAULT_WORKFLOW_FILTERS, owner: 'user-1', executions: 'none' }),
		).toBe(2);
	});

	describe('filterWorkflows', () => {
		const rows = [
			workflow({ id: 'invoices', name: 'Sync Invoices' }),
			workflow({ id: 'orders', name: 'Sync orders' }),
			workflow({ id: 'report', name: 'Daily report' }),
		];

		it('should search names without regard to case', () => {
			const result = filterWorkflows(
				rows,
				'sync',
				DEFAULT_WORKFLOW_FILTERS,
				{ migratedIds: new Set() },
				now,
			);

			expect(result.map((row) => row.id)).toEqual(['invoices', 'orders']);
		});

		it('should leave a migrated row out of the open state filter', () => {
			const context = { migratedIds: new Set(['orders']) };
			const filters = { ...DEFAULT_WORKFLOW_FILTERS, state: 'open' as const };

			expect(filterWorkflows(rows, '', filters, context, now).map((row) => row.id)).toEqual([
				'invoices',
				'report',
			]);
		});
	});

	it('should count the rows for each quick filter', () => {
		const me = owner('me');
		const rows = [
			workflow({ id: '1', owner: me }),
			workflow({ id: '2', owner: me, status: 'wont_fix' }),
			workflow({ id: '3', owner: owner('other'), status: 'notified' }),
			workflow({ id: '4' }),
			workflow({ id: '5', status: 'fixed_unpublished' }),
		];
		const context = { migratedIds: new Set(['5']) };

		expect(countQuickFilters(rows, context, 'me', false)).toEqual({
			assignedToMe: 2,
			open: 3,
			wontFix: 1,
			unassigned: 2,
		});
	});

	it('should count archived rows only when the table shows them', () => {
		const rows = [
			workflow({ id: '1' }),
			workflow({ id: '2', status: 'wont_fix', isArchived: true }),
			workflow({ id: '3', isArchived: true }),
		];
		const context = { migratedIds: new Set<string>() };

		expect(countQuickFilters(rows, context, 'me', false)).toEqual({
			assignedToMe: 0,
			open: 1,
			wontFix: 0,
			unassigned: 1,
		});
		expect(countQuickFilters(rows, context, 'me', true)).toEqual({
			assignedToMe: 0,
			open: 2,
			wontFix: 1,
			unassigned: 3,
		});
	});
});
