import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { PolicyCheckFailedError } from '../policy-check-failed.error';
import { isPolicyError, logPolicyCheckFailure } from '../policy-error';
import { PolicyViolationError } from '../policy-violation.error';

describe('policy-error', () => {
	const violation = new PolicyViolationError([
		{ kind: 'execution-limit', checkId: 'execution-limit', message: 'Limit reached' },
	]);
	const checkFailure = new PolicyCheckFailedError('executionAdmission', ['corr-1', 'corr-2']);

	describe('isPolicyError', () => {
		it.each([
			['a policy violation', violation],
			['a flattened policy violation', { ...violation, message: violation.message }],
			['a policy check failure', checkFailure],
			['a flattened policy check failure', { ...checkFailure, message: checkFailure.message }],
		])('returns true for %s', (_label, error) => {
			expect(isPolicyError(error)).toBe(true);
		});

		it.each([
			['an ordinary error', new Error('boom')],
			['an unrelated object', { message: 'boom' }],
			['null', null],
			['undefined', undefined],
		])('returns false for %s', (_label, value) => {
			expect(isPolicyError(value)).toBe(false);
		});
	});

	describe('logPolicyCheckFailure', () => {
		it.each([
			['a live policy check failure', checkFailure],
			['a flattened policy check failure', { ...checkFailure, message: checkFailure.message }],
		])('logs correlation IDs for %s', (_label, error) => {
			const logger = mock<Pick<Logger, 'error'>>();

			logPolicyCheckFailure(error, logger);

			expect(logger.error).toHaveBeenCalledExactlyOnceWith(
				'Correlation IDs of the failed policy checks: corr-1, corr-2',
			);
		});

		it.each([
			['a policy violation', violation],
			['an ordinary error', new Error('boom')],
			['null', null],
		])('does not log for %s', (_label, value) => {
			const logger = mock<Pick<Logger, 'error'>>();

			logPolicyCheckFailure(value, logger);

			expect(logger.error).not.toHaveBeenCalled();
		});
	});
});
