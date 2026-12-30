import { EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING } from '../../../schemas/execution-limit-settings.schema';
import {
	AssignExecutionLimitPolicyProjectsDto,
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyPageQueryDto,
	ExecutionLimitScopePolicyDto,
	UnassignExecutionLimitPolicyProjectsQueryDto,
	UpdateExecutionLimitPolicyDto,
	toExecutionLimitScopePolicy,
} from '../execution-limit-policy.dto';

const TOO_MANY_PROJECTS = 'A request can change at most 100 projects';
const ids = (count: number) => Array.from({ length: count }, (_, i) => `project-${i}`);

describe('CreateExecutionLimitPolicyDto', () => {
	const valid = { name: 'Standard team', periodUnit: 'month' as const, maxExecutions: 10_000 };

	test('accepts a valid body', () => {
		expect(CreateExecutionLimitPolicyDto.parse(valid)).toEqual(valid);
	});

	test('trims the name', () => {
		const result = CreateExecutionLimitPolicyDto.parse({ ...valid, name: '  Standard team  ' });

		expect(result.name).toBe('Standard team');
	});

	test('accepts null maxExecutions', () => {
		const result = CreateExecutionLimitPolicyDto.parse({ ...valid, maxExecutions: null });

		expect(result.maxExecutions).toBeNull();
	});

	test('accepts a name of 128 characters', () => {
		const result = CreateExecutionLimitPolicyDto.safeParse({ ...valid, name: 'a'.repeat(128) });

		expect(result.success).toBe(true);
	});

	test.each([
		['an empty name', { name: '' }],
		['a whitespace name', { name: '   ' }],
		['a name above 128 characters', { name: 'a'.repeat(129) }],
		['an unknown period', { periodUnit: 'decade' }],
		['maxExecutions of 0', { maxExecutions: 0 }],
		['a non-integer maxExecutions', { maxExecutions: 1.5 }],
		[
			'maxExecutions above the ceiling',
			{ maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING + 1 },
		],
		['an unknown field', { extra: true }],
	])('rejects %s', (_label, override) => {
		expect(CreateExecutionLimitPolicyDto.safeParse({ ...valid, ...override }).success).toBe(false);
	});

	test('accepts maxExecutions at the ceiling', () => {
		const result = CreateExecutionLimitPolicyDto.safeParse({
			...valid,
			maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
		});

		expect(result.success).toBe(true);
	});

	test('accepts a description and trims it', () => {
		const result = CreateExecutionLimitPolicyDto.parse({ ...valid, description: '  Plan A  ' });

		expect(result.description).toBe('Plan A');
	});

	test('accepts a null description and no description', () => {
		expect(
			CreateExecutionLimitPolicyDto.parse({ ...valid, description: null }).description,
		).toBeNull();
		expect(CreateExecutionLimitPolicyDto.parse(valid)).not.toHaveProperty('description');
	});

	test('accepts a description of 255 characters after the trim', () => {
		const description = ` ${'a'.repeat(255)} `;

		expect(CreateExecutionLimitPolicyDto.safeParse({ ...valid, description }).success).toBe(true);
	});

	test.each([
		['a description above 255 characters', 'a'.repeat(256)],
		['a description that is not a string', 5],
	])('rejects %s', (_label, description) => {
		expect(CreateExecutionLimitPolicyDto.safeParse({ ...valid, description }).success).toBe(false);
	});

	test.each(['name', 'periodUnit', 'maxExecutions'])('rejects a body without %s', (field) => {
		const { [field as keyof typeof valid]: _omitted, ...rest } = valid;

		expect(CreateExecutionLimitPolicyDto.safeParse(rest).success).toBe(false);
	});
});

describe('UpdateExecutionLimitPolicyDto', () => {
	test('accepts an empty body', () => {
		expect(UpdateExecutionLimitPolicyDto.parse({})).toEqual({});
	});

	test.each([
		['name', { name: 'Renamed' }],
		['periodUnit', { periodUnit: 'week' }],
		['maxExecutions', { maxExecutions: 5 }],
		['a null maxExecutions', { maxExecutions: null }],
		['a description', { description: 'Plan A' }],
		['a null description', { description: null }],
	])('accepts %s alone', (_label, body) => {
		expect(UpdateExecutionLimitPolicyDto.parse(body)).toEqual(body);
	});

	test('rejects an unknown field', () => {
		expect(UpdateExecutionLimitPolicyDto.safeParse({ extra: true }).success).toBe(false);
	});

	test('rejects an invalid value of a present field', () => {
		expect(UpdateExecutionLimitPolicyDto.safeParse({ name: '  ' }).success).toBe(false);
	});

	test('accepts a description of 255 characters and rejects one of 256', () => {
		expect(UpdateExecutionLimitPolicyDto.safeParse({ description: 'a'.repeat(255) }).success).toBe(
			true,
		);
		expect(UpdateExecutionLimitPolicyDto.safeParse({ description: 'a'.repeat(256) }).success).toBe(
			false,
		);
	});
});

describe('DuplicateExecutionLimitPolicyDto', () => {
	test('accepts a name and trims it', () => {
		expect(DuplicateExecutionLimitPolicyDto.parse({ name: ' Copy ' })).toEqual({ name: 'Copy' });
	});

	test('rejects a body without a name', () => {
		expect(DuplicateExecutionLimitPolicyDto.safeParse({}).success).toBe(false);
	});

	test('rejects an unknown field', () => {
		const result = DuplicateExecutionLimitPolicyDto.safeParse({ name: 'Copy', extra: 1 });

		expect(result.success).toBe(false);
	});
});

describe('AssignExecutionLimitPolicyProjectsDto', () => {
	test.each([1, 100])('accepts %i project ids', (count) => {
		const result = AssignExecutionLimitPolicyProjectsDto.safeParse({ projectIds: ids(count) });

		expect(result.success).toBe(true);
	});

	test('rejects 0 project ids', () => {
		expect(AssignExecutionLimitPolicyProjectsDto.safeParse({ projectIds: [] }).success).toBe(false);
	});

	test('rejects 101 project ids with the limit message', () => {
		const result = AssignExecutionLimitPolicyProjectsDto.safeParse({ projectIds: ids(101) });

		expect(result.success).toBe(false);
		expect(result.error?.issues[0].message).toBe(TOO_MANY_PROJECTS);
	});

	test('rejects an empty id and an id above 36 characters', () => {
		expect(AssignExecutionLimitPolicyProjectsDto.safeParse({ projectIds: [''] }).success).toBe(
			false,
		);
		expect(
			AssignExecutionLimitPolicyProjectsDto.safeParse({ projectIds: ['a'.repeat(37)] }).success,
		).toBe(false);
	});

	test('rejects an unknown field', () => {
		const result = AssignExecutionLimitPolicyProjectsDto.safeParse({
			projectIds: ['a'],
			extra: true,
		});

		expect(result.success).toBe(false);
	});
});

describe('UnassignExecutionLimitPolicyProjectsQueryDto', () => {
	test('splits comma-separated ids and trims them', () => {
		const result = UnassignExecutionLimitPolicyProjectsQueryDto.parse({ projectIds: 'a,b, c' });

		expect(result.projectIds).toEqual(['a', 'b', 'c']);
	});

	test('drops empty entries between commas', () => {
		const result = UnassignExecutionLimitPolicyProjectsQueryDto.parse({ projectIds: 'a,,b,' });

		expect(result.projectIds).toEqual(['a', 'b']);
	});

	test.each([
		['an empty string', ''],
		['only commas', ',,'],
	])('rejects %s', (_label, projectIds) => {
		expect(UnassignExecutionLimitPolicyProjectsQueryDto.safeParse({ projectIds }).success).toBe(
			false,
		);
	});

	test('rejects 101 ids with the limit message', () => {
		const result = UnassignExecutionLimitPolicyProjectsQueryDto.safeParse({
			projectIds: ids(101).join(','),
		});

		expect(result.success).toBe(false);
		expect(result.error?.issues[0].message).toBe(TOO_MANY_PROJECTS);
	});

	test('rejects a string longer than 3700 characters', () => {
		const result = UnassignExecutionLimitPolicyProjectsQueryDto.safeParse({
			projectIds: 'a'.repeat(3701),
		});

		expect(result.success).toBe(false);
		expect(result.error?.issues[0].message).toBe(TOO_MANY_PROJECTS);
	});

	test('rejects a missing projectIds', () => {
		expect(UnassignExecutionLimitPolicyProjectsQueryDto.safeParse({}).success).toBe(false);
	});
});

describe('ExecutionLimitPolicyPageQueryDto', () => {
	const Dto = ExecutionLimitPolicyPageQueryDto;

	test('defaults the limit to 100 and leaves the cursor out', () => {
		expect(Dto.parse({})).toEqual({ limit: 100 });
	});

	test('parses a string limit and keeps the cursor', () => {
		expect(Dto.parse({ limit: '20', cursor: 'abc' })).toEqual({ limit: 20, cursor: 'abc' });
	});

	test('caps the limit at 250', () => {
		expect(Dto.parse({ limit: '1000' }).limit).toBe(250);
	});

	test('rejects a limit that is not an integer', () => {
		expect(Dto.safeParse({ limit: 'abc' }).success).toBe(false);
	});
});

describe('ExecutionLimitPolicyDto', () => {
	test('drops fields that are not public', () => {
		const source = {
			id: 'a1',
			name: 'Standard',
			description: 'For standard teams',
			periodUnit: 'week' as const,
			maxExecutions: null,
			projectCount: 3,
			scopes: ['newProjects'],
			createdAt: new Date(),
		};

		expect(ExecutionLimitPolicyDto.parse(source)).toEqual({
			id: 'a1',
			name: 'Standard',
			description: 'For standard teams',
			periodUnit: 'week',
			maxExecutions: null,
			projectCount: 3,
			scopes: ['newProjects'],
		});
	});

	test('rejects a source with no description', () => {
		const source = {
			id: 'a1',
			name: 'Standard',
			periodUnit: 'week' as const,
			maxExecutions: null,
			projectCount: 3,
			scopes: [],
		};

		expect(ExecutionLimitPolicyDto.safeParse(source).success).toBe(false);
		expect(ExecutionLimitPolicyDto.safeParse({ ...source, description: null }).success).toBe(true);
	});

	test('rejects an unknown scope', () => {
		const source = {
			id: 'a1',
			name: 'Standard',
			description: null,
			periodUnit: 'week' as const,
			maxExecutions: null,
			projectCount: 3,
			scopes: ['instance'],
		};

		expect(ExecutionLimitPolicyDto.safeParse(source).success).toBe(false);
	});
});

describe('toExecutionLimitScopePolicy', () => {
	test('maps the policy of a scope to its id, name, description, period and maximum', () => {
		expect(
			toExecutionLimitScopePolicy({
				id: 'policy-1',
				name: 'Standard team',
				description: 'For standard teams',
				periodUnit: 'week',
				maxExecutions: null,
			}),
		).toEqual({
			policy: {
				id: 'policy-1',
				name: 'Standard team',
				description: 'For standard teams',
				periodUnit: 'week',
				maxExecutions: null,
			},
		});
	});

	test('maps a scope with no policy to a null policy', () => {
		expect(toExecutionLimitScopePolicy(null)).toEqual({ policy: null });
	});

	test('keeps only id, name, description, periodUnit and maxExecutions', () => {
		const policyWithCount = {
			id: 'policy-1',
			name: 'Standard team',
			description: null,
			periodUnit: 'day' as const,
			maxExecutions: 5,
			projectCount: 3,
		};

		expect(toExecutionLimitScopePolicy(policyWithCount)).toEqual({
			policy: {
				id: 'policy-1',
				name: 'Standard team',
				description: null,
				periodUnit: 'day',
				maxExecutions: 5,
			},
		});
	});

	test('keeps scopes out of the scope policy', () => {
		const policy = {
			id: '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11',
			name: 'Standard team',
			description: null,
			periodUnit: 'month' as const,
			maxExecutions: 1000,
		};

		expect(
			ExecutionLimitScopePolicyDto.parse({ policy: { ...policy, scopes: ['newProjects'] } }),
		).toEqual({ policy });
	});

	test('produces output that the response DTO accepts', () => {
		const withPolicy = toExecutionLimitScopePolicy({
			id: '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11',
			name: 'Standard team',
			description: null,
			periodUnit: 'month',
			maxExecutions: 1000,
		});

		expect(ExecutionLimitScopePolicyDto.safeParse(withPolicy).success).toBe(true);
		expect(ExecutionLimitScopePolicyDto.safeParse(toExecutionLimitScopePolicy(null)).success).toBe(
			true,
		);
	});
});
