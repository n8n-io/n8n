import type { ExecutionUsageSource } from '../execution-usage.dto';
import {
	ListProjectExecutionUsageQueryDto,
	ProjectExecutionUsageDto,
	ProjectExecutionUsageListDto,
	ProjectExecutionUsageListItemDto,
	toProjectExecutionUsage,
	toProjectExecutionUsageListItem,
} from '../project-execution-usage.dto';

const POLICY_ID = '0195f3a2-8c41-7d2e-9b6a-3f1e2d4c5b6a';

const usage: ExecutionUsageSource = {
	period: { unit: 'week', firstDay: '2026-11-30', resetsAt: new Date('2026-12-07T00:00:00.000Z') },
	executions: 40,
};

const valid = {
	periodUnit: 'week',
	periodStart: '2026-11-30',
	resetsAt: '2026-12-07T00:00:00.000Z',
	maxExecutions: 100,
	workflowExecutions: 40,
	remaining: 60,
	projectId: 'project-1',
	source: 'policy',
	policyId: POLICY_ID,
	policyName: 'Standard team',
};

describe('toProjectExecutionUsage', () => {
	test('returns source policy with the ID and the name of a named policy, and maps the usage and the limit', () => {
		const result = toProjectExecutionUsage({
			projectId: 'project-1',
			usage,
			limits: {
				periodUnit: 'month',
				maxExecutions: 100,
				policy: { id: POLICY_ID, name: 'Standard team' },
			},
		});

		expect(result).toEqual(valid);
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns source project with a null policy ID and name for the own limits of a project', () => {
		const result = toProjectExecutionUsage({
			projectId: 'project-1',
			usage,
			limits: {
				periodUnit: 'month',
				maxExecutions: 100,
				policy: { id: POLICY_ID, name: null },
			},
		});

		expect(result).toMatchObject({
			source: 'project',
			policyId: null,
			policyName: null,
			maxExecutions: 100,
			workflowExecutions: 40,
		});
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns null for maxExecutions and remaining when the policy has no maximum', () => {
		const result = toProjectExecutionUsage({
			projectId: 'project-1',
			usage,
			limits: {
				periodUnit: 'month',
				maxExecutions: null,
				policy: { id: POLICY_ID, name: 'Unlimited' },
			},
		});

		expect(result).toMatchObject({
			maxExecutions: null,
			remaining: null,
			workflowExecutions: 40,
			source: 'policy',
			policyId: POLICY_ID,
		});
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns source none, the project ID and null for every other field when the project has no policy', () => {
		const result = toProjectExecutionUsage({ projectId: 'project-1', usage: null, limits: null });

		expect(result).toEqual({
			periodUnit: null,
			periodStart: null,
			resetsAt: null,
			maxExecutions: null,
			workflowExecutions: null,
			remaining: null,
			projectId: 'project-1',
			source: 'none',
			policyId: null,
			policyName: null,
		});
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns only the public fields', () => {
		const limits = {
			maxExecutions: 100,
			periodUnit: 'week' as const,
			policy: { id: POLICY_ID, name: 'Standard team', internal: true },
		};

		expect(
			Object.keys(toProjectExecutionUsage({ projectId: 'project-1', usage, limits })).sort(),
		).toEqual(Object.keys(valid).sort());
	});
});

describe('ProjectExecutionUsageDto', () => {
	test.each([
		['projectId missing', { projectId: undefined }],
		['policyId missing', { policyId: undefined }],
		['policyName missing', { policyName: undefined }],
		['policyId not a string', { policyId: 1 }],
		['source missing', { source: undefined }],
		['unknown source', { source: 'instance' }],
		['negative workflowExecutions', { workflowExecutions: -1 }],
	])('rejects an item with %s', (_, override) => {
		expect(ProjectExecutionUsageDto.safeParse({ ...valid, ...override }).success).toBe(false);
	});
});

describe('ProjectExecutionUsageListDto', () => {
	test('accepts a page with a next cursor, and an empty last page', () => {
		expect(
			ProjectExecutionUsageListDto.safeParse({ data: [valid], nextCursor: 'abc' }).success,
		).toBe(true);
		expect(ProjectExecutionUsageListDto.safeParse({ data: [], nextCursor: null }).success).toBe(
			true,
		);
	});
});

describe('toProjectExecutionUsageListItem', () => {
	test('maps a named policy to a valid list item with source policy', () => {
		const result = toProjectExecutionUsageListItem({
			projectId: 'project-1',
			usage,
			limits: {
				periodUnit: 'month',
				maxExecutions: 100,
				policy: { id: POLICY_ID, name: 'Standard team' },
			},
		});

		expect(result).toEqual(valid);
		expect(ProjectExecutionUsageListItemDto.safeParse(result).success).toBe(true);
	});

	test('maps own limits to a valid list item with source project and a null policy ID and name', () => {
		const result = toProjectExecutionUsageListItem({
			projectId: 'project-1',
			usage,
			limits: { periodUnit: 'month', maxExecutions: 100, policy: { id: POLICY_ID, name: null } },
		});

		expect(result).toEqual({ ...valid, source: 'project', policyId: null, policyName: null });
		expect(ProjectExecutionUsageListItemDto.safeParse(result).success).toBe(true);
	});
});

describe('ProjectExecutionUsageListItemDto', () => {
	test('accepts a policy with no maximum', () => {
		expect(
			ProjectExecutionUsageListItemDto.safeParse({ ...valid, maxExecutions: null, remaining: null })
				.success,
		).toBe(true);
	});

	test.each([
		['a null periodUnit', { periodUnit: null }],
		['a null periodStart', { periodStart: null }],
		['a null resetsAt', { resetsAt: null }],
		['a null workflowExecutions', { workflowExecutions: null }],
		['source none', { source: 'none' }],
	])('rejects an item with %s, because each project in the list has a policy', (_, override) => {
		expect(ProjectExecutionUsageListItemDto.safeParse({ ...valid, ...override }).success).toBe(
			false,
		);
	});
});

describe('ListProjectExecutionUsageQueryDto', () => {
	test('uses the default limit, caps the limit at 250, and keeps the cursor', () => {
		expect(ListProjectExecutionUsageQueryDto.parse({})).toEqual({ limit: 100 });
		expect(ListProjectExecutionUsageQueryDto.parse({ limit: '1000', cursor: 'abc' })).toEqual({
			limit: 250,
			cursor: 'abc',
		});
	});
});
