import { EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING } from '../../../schemas/execution-limit-settings.schema';
import {
	InstanceExecutionLimitDto,
	PutInstanceExecutionLimitDto,
	toInstanceExecutionLimit,
} from '../instance-execution-limit.dto';

describe('InstanceExecutionLimitDto and PutInstanceExecutionLimitDto', () => {
	const valid = {
		periodUnit: 'month' as const,
		maxExecutions: 100_000,
	};

	test('accepts a full object with caps', () => {
		expect(PutInstanceExecutionLimitDto.parse(valid)).toEqual(valid);
		expect(InstanceExecutionLimitDto.parse(valid)).toEqual(valid);
	});

	test('accepts a fresh instance shape with null caps', () => {
		const fresh = {
			periodUnit: 'month' as const,
			maxExecutions: null,
		};

		expect(PutInstanceExecutionLimitDto.parse(fresh)).toEqual(fresh);
		expect(InstanceExecutionLimitDto.parse(fresh)).toEqual(fresh);
	});

	test('accepts a cap at the ceiling', () => {
		const atCeiling = {
			...valid,
			maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
		};

		expect(PutInstanceExecutionLimitDto.safeParse(atCeiling).success).toBe(true);
	});

	test.each([
		['missing periodUnit', { maxExecutions: 100 }],
		['missing maxExecutions', { periodUnit: 'month' }],
		['unknown periodUnit', { ...valid, periodUnit: 'year' }],
		['zero maxExecutions', { ...valid, maxExecutions: 0 }],
		['negative maxExecutions', { ...valid, maxExecutions: -1 }],
		['cap above ceiling', { ...valid, maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING + 1 }],
		['fractional maxExecutions', { ...valid, maxExecutions: 10.5 }],
		['unknown extra field', { ...valid, extra: true }],
		['defaultProjectMaxExecutions', { ...valid, defaultProjectMaxExecutions: 10_000 }],
	])('PutInstanceExecutionLimitDto rejects %s', (_, payload) => {
		expect(PutInstanceExecutionLimitDto.safeParse(payload).success).toBe(false);
	});

	test('toInstanceExecutionLimit maps instanceMaxExecutions to maxExecutions', () => {
		expect(
			toInstanceExecutionLimit({
				periodUnit: 'month',
				instanceMaxExecutions: 100_000,
			}),
		).toEqual(valid);
	});
});
