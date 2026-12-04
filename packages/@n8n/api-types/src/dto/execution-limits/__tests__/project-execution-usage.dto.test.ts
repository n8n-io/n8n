import type { ExecutionUsageSource } from '../execution-usage.dto';
import {
	ListProjectExecutionUsageQueryDto,
	ProjectExecutionUsageDto,
	ProjectExecutionUsageListDto,
	ProjectExecutionUsageQueryDto,
	toProjectExecutionUsage,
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
	policyId: POLICY_ID,
	policyName: 'Standard team',
};

describe('toProjectExecutionUsage', () => {
	test('returns the period unit of the policy and the usage of the counted period', () => {
		const dayUsage: ExecutionUsageSource = {
			period: {
				unit: 'day',
				firstDay: '2026-12-04',
				resetsAt: new Date('2026-12-05T00:00:00.000Z'),
			},
			executions: 30,
		};

		expect(
			toProjectExecutionUsage('project-1', dayUsage, {
				periodUnit: 'month',
				maxExecutions: 1000,
				policy: { id: POLICY_ID, name: 'Standard team' },
			}),
		).toMatchObject({
			periodUnit: 'month',
			periodStart: '2026-12-04',
			resetsAt: '2026-12-05T00:00:00.000Z',
			workflowExecutions: 30,
			maxExecutions: 1000,
			remaining: 970,
		});
	});

	test('maps the usage, the limit and the name and ID of a named policy', () => {
		const result = toProjectExecutionUsage('project-1', usage, {
			periodUnit: 'week',
			maxExecutions: 100,
			policy: { id: POLICY_ID, name: 'Standard team' },
		});

		expect(result).toEqual(valid);
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns the policy ID and a null policy name for the own limits of a project', () => {
		const result = toProjectExecutionUsage('project-1', usage, {
			periodUnit: 'week',
			maxExecutions: 100,
			policy: { id: POLICY_ID, name: null },
		});

		expect(result).toMatchObject({ policyId: POLICY_ID, policyName: null, maxExecutions: 100 });
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns null for maxExecutions and remaining when the policy has no maximum', () => {
		const result = toProjectExecutionUsage('project-1', usage, {
			periodUnit: 'week',
			maxExecutions: null,
			policy: { id: POLICY_ID, name: 'Unlimited' },
		});

		expect(result).toMatchObject({
			maxExecutions: null,
			remaining: null,
			workflowExecutions: 40,
			policyId: POLICY_ID,
		});
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns the period unit of the usage and null for the limit and the policy fields when the project has no policy', () => {
		const result = toProjectExecutionUsage('project-1', usage, null);

		expect(result).toMatchObject({
			periodUnit: 'week',
			maxExecutions: null,
			remaining: null,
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

		expect(Object.keys(toProjectExecutionUsage('project-1', usage, limits)).sort()).toEqual(
			Object.keys(valid).sort(),
		);
	});
});

describe('ProjectExecutionUsageDto', () => {
	test.each([
		['projectId missing', { projectId: undefined }],
		['policyId missing', { policyId: undefined }],
		['policyName missing', { policyName: undefined }],
		['policyId not a string', { policyId: 1 }],
		['negative workflowExecutions', { workflowExecutions: -1 }],
	])('rejects an item with %s', (_, override) => {
		expect(ProjectExecutionUsageDto.safeParse({ ...valid, ...override }).success).toBe(false);
	});
});

describe('ProjectExecutionUsageQueryDto', () => {
	test('accepts no period and each period unit, and rejects an unknown period', () => {
		expect(ProjectExecutionUsageQueryDto.parse({})).toEqual({});
		for (const period of ['day', 'week', 'month']) {
			expect(ProjectExecutionUsageQueryDto.parse({ period })).toEqual({ period });
		}
		expect(ProjectExecutionUsageQueryDto.safeParse({ period: 'year' }).success).toBe(false);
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

describe('ListProjectExecutionUsageQueryDto', () => {
	test('uses the default limit, caps the limit at 250, and keeps the cursor', () => {
		expect(ListProjectExecutionUsageQueryDto.parse({})).toEqual({ limit: 100 });
		expect(ListProjectExecutionUsageQueryDto.parse({ limit: '1000', cursor: 'abc' })).toEqual({
			limit: 250,
			cursor: 'abc',
		});
	});
});
