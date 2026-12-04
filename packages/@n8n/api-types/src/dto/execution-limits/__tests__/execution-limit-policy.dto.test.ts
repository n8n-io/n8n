import { EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING } from '../../../schemas/execution-limit-settings.schema';
import {
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyPageQueryDto,
	toExecutionLimitPolicy,
	UpdateExecutionLimitPolicyDto,
} from '../execution-limit-policy.dto';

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
	])('accepts %s alone', (_label, body) => {
		expect(UpdateExecutionLimitPolicyDto.parse(body)).toEqual(body);
	});

	test('rejects an unknown field', () => {
		expect(UpdateExecutionLimitPolicyDto.safeParse({ extra: true }).success).toBe(false);
	});

	test('rejects an invalid value of a present field', () => {
		expect(UpdateExecutionLimitPolicyDto.safeParse({ name: '  ' }).success).toBe(false);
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

describe('toExecutionLimitPolicy', () => {
	test('maps the policy fields and drops extra ones', () => {
		const source = {
			id: 'a1',
			name: 'Standard',
			periodUnit: 'week' as const,
			maxExecutions: null,
			projectCount: 3,
			createdAt: new Date(),
		};

		expect(toExecutionLimitPolicy(source)).toEqual({
			id: 'a1',
			name: 'Standard',
			periodUnit: 'week',
			maxExecutions: null,
			projectCount: 3,
		});
	});
});
