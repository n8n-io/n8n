import { BadRequestError } from '@n8n/errors';

import { toValidPolicyInput, toValidPolicyScope } from '../execution-limit-policy-input';

describe('toValidPolicyScope', () => {
	it.each(['newProjects', 'personalProjects'])('accepts %s', (scope) => {
		expect(toValidPolicyScope(scope)).toBe(scope);
	});

	it.each(['instance', 'unknown'])('rejects %s', (scope) => {
		expect(() => toValidPolicyScope(scope)).toThrow(BadRequestError);
	});
});

describe('toValidPolicyInput description', () => {
	const values = { name: 'Standard', periodUnit: 'month' as const, maxExecutions: 10 };

	it.each([
		['a text of 255 characters', 'a'.repeat(255), 'a'.repeat(255)],
		['an empty text', '', null],
		['null', null, null],
		['no description', undefined, null],
	])('returns the description for %s', (_label, description, expected) => {
		expect(toValidPolicyInput({ ...values, description }).description).toBe(expected);
	});
});
