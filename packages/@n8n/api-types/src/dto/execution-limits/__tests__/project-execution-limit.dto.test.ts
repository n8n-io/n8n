import { EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING } from '../../../schemas/execution-limit-settings.schema';
import {
	ProjectExecutionLimitDto,
	PutProjectExecutionLimitDto,
	toProjectExecutionLimit,
} from '../project-execution-limit.dto';

describe('PutProjectExecutionLimitDto', () => {
	const project = {
		source: 'project' as const,
		periodUnit: 'month' as const,
		maxExecutions: 10_000,
	};
	const policyId = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11';
	const policy = { source: 'policy' as const, policyId };

	test('accepts source project with a period and a maximum', () => {
		expect(PutProjectExecutionLimitDto.parse(project)).toEqual(project);
	});

	test('accepts source policy with a policy id', () => {
		expect(PutProjectExecutionLimitDto.parse(policy)).toEqual(policy);
	});

	test('accepts a null maximum', () => {
		const noMax = { source: 'project' as const, periodUnit: 'day' as const, maxExecutions: null };

		expect(PutProjectExecutionLimitDto.parse(noMax)).toEqual(noMax);
	});

	test('accepts a maximum at the ceiling', () => {
		const result = PutProjectExecutionLimitDto.safeParse({
			...project,
			maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
		});

		expect(result.success).toBe(true);
	});

	test('lowercases an upper-case policy id', () => {
		const parsed = PutProjectExecutionLimitDto.parse({
			source: 'policy',
			policyId: policyId.toUpperCase(),
		});

		expect(parsed).toEqual(policy);
	});

	test('exposes the same schema through the static schema property', () => {
		expect(PutProjectExecutionLimitDto.schema.safeParse(policy).success).toBe(true);
		expect(PutProjectExecutionLimitDto.schema.safeParse({ source: 'other' }).success).toBe(false);
	});

	test.each([
		['a missing source', { periodUnit: 'month', maxExecutions: 10 }],
		['an unknown source', { ...project, source: 'instance' }],
		['an empty body', {}],
		['a body that is not an object', 'project'],
		['source project without a maximum', { source: 'project', periodUnit: 'month' }],
		['source project without a period', { source: 'project', maxExecutions: 10 }],
		['source project with only the source', { source: 'project' }],
		['source project with a policy id', { ...project, policyId }],
		['source project with an unknown extra field', { ...project, extra: true }],
		['source policy without a policy id', { source: 'policy' }],
		['source policy with limits', { ...policy, periodUnit: 'month', maxExecutions: 10 }],
		['source policy with only a period', { ...policy, periodUnit: 'month' }],
		['source policy with a null maximum', { ...policy, maxExecutions: null }],
		['source policy with an unknown extra field', { ...policy, extra: true }],
		['an unknown periodUnit', { ...project, periodUnit: 'year' }],
		['a zero maxExecutions', { ...project, maxExecutions: 0 }],
		['a negative maxExecutions', { ...project, maxExecutions: -1 }],
		['a fractional maxExecutions', { ...project, maxExecutions: 1.5 }],
		[
			'a maxExecutions above the ceiling',
			{ ...project, maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING + 1 },
		],
		['an empty policyId', { ...policy, policyId: '' }],
		['a policyId that is not a UUID', { ...policy, policyId: 'not-a-uuid' }],
		['a policyId that is not a string', { ...policy, policyId: 5 }],
	])('rejects %s', (_, payload) => {
		expect(PutProjectExecutionLimitDto.safeParse(payload).success).toBe(false);
	});

	test('parse throws for an invalid body', () => {
		expect(() => PutProjectExecutionLimitDto.parse({ source: 'policy' })).toThrow();
	});
});

describe('ProjectExecutionLimitDto', () => {
	const none = {
		source: 'none',
		policyId: null,
		policyName: null,
		periodUnit: null,
		maxExecutions: null,
	};

	test('accepts the shape of each source', () => {
		const project = { ...none, source: 'project', periodUnit: 'week', maxExecutions: 5 };
		const policy = { ...project, source: 'policy', policyId: 'id-1', policyName: 'Standard' };

		expect(ProjectExecutionLimitDto.safeParse(none).success).toBe(true);
		expect(ProjectExecutionLimitDto.safeParse(project).success).toBe(true);
		expect(ProjectExecutionLimitDto.safeParse(policy).success).toBe(true);
	});

	test('rejects an unknown source', () => {
		expect(ProjectExecutionLimitDto.safeParse({ ...none, source: 'other' }).success).toBe(false);
	});
});

describe('toProjectExecutionLimit', () => {
	test('maps null to source none with null fields', () => {
		expect(toProjectExecutionLimit(null)).toEqual({
			source: 'none',
			policyId: null,
			policyName: null,
			periodUnit: null,
			maxExecutions: null,
		});
	});

	test('maps a policy with no name to source project with no policy id or name', () => {
		expect(
			toProjectExecutionLimit({
				periodUnit: 'week',
				maxExecutions: 20,
				policy: { id: 'own-1', name: null },
			}),
		).toEqual({
			source: 'project',
			policyId: null,
			policyName: null,
			periodUnit: 'week',
			maxExecutions: 20,
		});
	});

	test('maps a named policy to source policy with its id and name', () => {
		expect(
			toProjectExecutionLimit({
				periodUnit: 'month',
				maxExecutions: null,
				policy: { id: 'policy-1', name: 'Standard' },
			}),
		).toEqual({
			source: 'policy',
			policyId: 'policy-1',
			policyName: 'Standard',
			periodUnit: 'month',
			maxExecutions: null,
		});
	});

	test('maps an empty policy name to source policy', () => {
		expect(
			toProjectExecutionLimit({
				periodUnit: 'day',
				maxExecutions: 1,
				policy: { id: 'policy-1', name: '' },
			}),
		).toMatchObject({ source: 'policy', policyId: 'policy-1', policyName: '' });
	});

	test('produces output that the response DTO accepts', () => {
		const dto = toProjectExecutionLimit({
			periodUnit: 'day',
			maxExecutions: 3,
			policy: { id: '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11', name: 'Standard' },
		});

		expect(ProjectExecutionLimitDto.safeParse(dto).success).toBe(true);
	});
});
