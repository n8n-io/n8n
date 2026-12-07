import type { ExecutionUsageSource } from '../execution-usage.dto';
import { ProjectExecutionUsageDto, toProjectExecutionUsage } from '../project-execution-usage.dto';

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
	test('maps the usage, the limit and the name and ID of a named policy', () => {
		const result = toProjectExecutionUsage({
			projectId: 'project-1',
			usage,
			limits: {
				maxExecutions: 100,
				policy: { id: POLICY_ID, name: 'Standard team' },
			},
		});

		expect(result).toEqual(valid);
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns the policy ID and a null policy name for the own limits of a project', () => {
		const result = toProjectExecutionUsage({
			projectId: 'project-1',
			usage,
			limits: {
				maxExecutions: 100,
				policy: { id: POLICY_ID, name: null },
			},
		});

		expect(result).toMatchObject({ policyId: POLICY_ID, policyName: null, maxExecutions: 100 });
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns null for maxExecutions and remaining when the policy has no maximum', () => {
		const result = toProjectExecutionUsage({
			projectId: 'project-1',
			usage,
			limits: {
				maxExecutions: null,
				policy: { id: POLICY_ID, name: 'Unlimited' },
			},
		});

		expect(result).toMatchObject({
			maxExecutions: null,
			remaining: null,
			workflowExecutions: 40,
			policyId: POLICY_ID,
		});
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns the project ID and null for every other field when the project has no policy', () => {
		const result = toProjectExecutionUsage({ projectId: 'project-1', usage: null, limits: null });

		expect(result).toEqual({
			periodUnit: null,
			periodStart: null,
			resetsAt: null,
			maxExecutions: null,
			workflowExecutions: null,
			remaining: null,
			projectId: 'project-1',
			policyId: null,
			policyName: null,
		});
		expect(ProjectExecutionUsageDto.safeParse(result).success).toBe(true);
	});

	test('returns only the public fields', () => {
		const limits = {
			maxExecutions: 100,
			periodUnit: 'week',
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
		['negative workflowExecutions', { workflowExecutions: -1 }],
	])('rejects an item with %s', (_, override) => {
		expect(ProjectExecutionUsageDto.safeParse({ ...valid, ...override }).success).toBe(false);
	});
});
