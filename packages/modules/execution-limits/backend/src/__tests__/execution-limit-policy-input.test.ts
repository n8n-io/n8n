import { BadRequestError } from '@n8n/errors';

import {
	toValidPolicyId,
	toValidPolicyInput,
	toValidPolicyScope,
} from '../execution-limit-policy-input';

describe('toValidPolicyScope', () => {
	it.each(['newProjects', 'personalProjects'])('accepts %s', (scope) => {
		expect(toValidPolicyScope(scope)).toBe(scope);
	});

	it.each(['instance', 'unknown'])('rejects %s', (scope) => {
		expect(() => toValidPolicyScope(scope)).toThrow(BadRequestError);
	});
});

describe('toValidPolicyId', () => {
	it('returns a UUID in upper case in lower case', () => {
		expect(toValidPolicyId('0F8FAD5B-D9CB-469F-A165-70867728950E')).toBe(
			'0f8fad5b-d9cb-469f-a165-70867728950e',
		);
	});

	it('rejects an id that is not a UUID', () => {
		expect(() => toValidPolicyId('not-a-uuid')).toThrow(BadRequestError);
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
