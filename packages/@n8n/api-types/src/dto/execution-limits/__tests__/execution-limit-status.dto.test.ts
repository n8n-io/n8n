import {
	InstanceExecutionLimitStatusDto,
	ListProjectExecutionLimitStatusQueryDto,
	ProjectExecutionLimitStatusDto,
	ProjectExecutionLimitStatusListItemDto,
	toInstanceExecutionLimitStatus,
	toProjectExecutionLimitStatus,
	toProjectExecutionLimitStatusListItem,
	type ExecutionUsageSource,
} from '../execution-limit-status.dto';

const POLICY_ID = '0195f3a2-8c41-7d2e-9b6a-3f1e2d4c5b6a';
const RESETS_AT = '2026-12-07T00:00:00.000Z';

const makeUsage = (executions: number): ExecutionUsageSource => ({
	period: { unit: 'week', firstDay: '2026-11-30', resetsAt: new Date(RESETS_AT) },
	executions,
});

const namedPolicy = (maxExecutions: number) => ({
	periodUnit: 'week' as const,
	maxExecutions,
	policy: { id: POLICY_ID, name: 'Standard team' },
});

describe('toInstanceExecutionLimitStatus', () => {
	test('returns the limit, the executions that remain and the next reset', () => {
		const result = toInstanceExecutionLimitStatus(makeUsage(40), 100);

		expect(result).toEqual({
			periodUnit: 'week',
			maxExecutions: 100,
			remaining: 60,
			resetsAt: RESETS_AT,
		});
		expect(InstanceExecutionLimitStatusDto.safeParse(result).success).toBe(true);
	});

	test.each([
		{ executions: 0, maxExecutions: 100, remaining: 100 },
		{ executions: 100, maxExecutions: 100, remaining: 0 },
		{ executions: 150, maxExecutions: 100, remaining: 0 },
		{ executions: 40, maxExecutions: null, remaining: null },
	])(
		'returns $remaining remaining for $executions executions and a maximum of $maxExecutions',
		({ executions, maxExecutions, remaining }) => {
			const result = toInstanceExecutionLimitStatus(makeUsage(executions), maxExecutions);

			expect(result.remaining).toBe(remaining);
		},
	);
});

describe('toProjectExecutionLimitStatus', () => {
	test('returns the ID and the name of a named policy with remaining and resetsAt', () => {
		const result = toProjectExecutionLimitStatus({
			projectId: 'project-1',
			usage: makeUsage(40),
			limits: namedPolicy(100),
		});

		expect(result).toEqual({
			projectId: 'project-1',
			policy: {
				id: POLICY_ID,
				name: 'Standard team',
				periodUnit: 'week',
				maxExecutions: 100,
				remaining: 60,
				resetsAt: RESETS_AT,
			},
		});
		expect(ProjectExecutionLimitStatusDto.safeParse(result).success).toBe(true);
	});

	test('returns a null ID and name for the own limits of a project', () => {
		const result = toProjectExecutionLimitStatus({
			projectId: 'project-1',
			usage: makeUsage(40),
			limits: { ...namedPolicy(100), policy: { id: POLICY_ID, name: null } },
		});

		expect(result.policy).toMatchObject({ id: null, name: null, remaining: 60 });
		expect(ProjectExecutionLimitStatusDto.safeParse(result).success).toBe(true);
	});

	test('returns a null policy when the project has no policy', () => {
		const result = toProjectExecutionLimitStatus({
			projectId: 'project-1',
			usage: null,
			limits: null,
		});

		expect(result).toEqual({ projectId: 'project-1', policy: null });
		expect(ProjectExecutionLimitStatusDto.safeParse(result).success).toBe(true);
	});
});

describe('toProjectExecutionLimitStatusListItem', () => {
	test('returns the project ID and the policy with its status, and no usage fields', () => {
		const result = toProjectExecutionLimitStatusListItem({
			projectId: 'project-1',
			usage: makeUsage(40),
			limits: namedPolicy(100),
		});

		expect(Object.keys(result).sort()).toEqual(['policy', 'projectId']);
		expect(Object.keys(result.policy).sort()).toEqual([
			'id',
			'maxExecutions',
			'name',
			'periodUnit',
			'remaining',
			'resetsAt',
		]);
		expect(ProjectExecutionLimitStatusListItemDto.safeParse(result).success).toBe(true);
	});
});

describe('ListProjectExecutionLimitStatusQueryDto', () => {
	test('uses the default limit, caps the limit at 250, and keeps the cursor', () => {
		expect(ListProjectExecutionLimitStatusQueryDto.parse({})).toEqual({ limit: 100 });
		expect(ListProjectExecutionLimitStatusQueryDto.parse({ limit: '1000', cursor: 'abc' })).toEqual(
			{
				limit: 250,
				cursor: 'abc',
			},
		);
	});
});
