import { toValidPolicyInput } from '../execution-limit-policy-input';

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
