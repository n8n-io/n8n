import { toValidPolicyInput } from '../execution-limit-policy-input';

describe('toValidPolicyInput description', () => {
	const values = { name: 'Standard', periodUnit: 'month' as const, maxExecutions: 10 };

	it.each([
		['a text', '  Plan A  ', 'Plan A'],
		['a text of 255 characters', 'a'.repeat(255), 'a'.repeat(255)],
		['an empty text', '', null],
		['spaces only', '   ', null],
		['null', null, null],
		['no description', undefined, null],
	])('returns the description for %s', (_label, description, expected) => {
		expect(toValidPolicyInput({ ...values, description }).description).toBe(expected);
	});

	it('rejects a description of more than 255 characters', () => {
		expect(() => toValidPolicyInput({ ...values, description: 'a'.repeat(256) })).toThrow(
			'The policy description must have at most 255 characters',
		);
	});
});
