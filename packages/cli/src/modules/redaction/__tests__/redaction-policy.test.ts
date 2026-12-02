import type { RedactionFloor } from '@n8n/api-types';
import type { WorkflowSettings } from 'n8n-workflow';

import { policyForFloor, policyMeetsFloor, raisePolicyToFloor } from '../redaction-policy';

type Policy = WorkflowSettings.RedactionPolicy;

describe('policyMeetsFloor', () => {
	// Exhaustive: every policy × every floor. Single source of truth for the matrix.
	const CASES: Array<[RedactionFloor, Policy, boolean]> = [
		['off', 'none', true],
		['off', 'manual-only', true],
		['off', 'non-manual', true],
		['off', 'all', true],

		['production', 'none', false],
		['production', 'manual-only', false],
		['production', 'non-manual', true],
		['production', 'all', true],

		['all', 'none', false],
		['all', 'manual-only', false],
		['all', 'non-manual', false],
		['all', 'all', true],
	];

	it.each(CASES)('floor=%s, policy=%s → %s', (floor, policy, expected) => {
		expect(policyMeetsFloor(policy, floor)).toBe(expected);
	});
});

describe('policyForFloor', () => {
	it.each<[RedactionFloor, Policy | undefined]>([
		['off', undefined],
		['production', 'non-manual'],
		['all', 'all'],
	])('floor=%s seeds %s', (floor, expected) => {
		expect(policyForFloor(floor)).toBe(expected);
	});

	// Invariant: a seeded policy always satisfies its own floor.
	it.each<RedactionFloor>(['production', 'all'])('seed for floor=%s meets that floor', (floor) => {
		const seed = policyForFloor(floor);
		expect(seed).toBeDefined();
		expect(policyMeetsFloor(seed as Policy, floor)).toBe(true);
	});
});

describe('raisePolicyToFloor', () => {
	// Exhaustive: every policy × every floor.
	const CASES: Array<[RedactionFloor, Policy, Policy]> = [
		['off', 'none', 'none'],
		['off', 'manual-only', 'manual-only'],
		['off', 'non-manual', 'non-manual'],
		['off', 'all', 'all'],

		['production', 'none', 'non-manual'],
		// Keeps manual redaction: not the 'non-manual' seed.
		['production', 'manual-only', 'all'],
		['production', 'non-manual', 'non-manual'],
		['production', 'all', 'all'],

		['all', 'none', 'all'],
		['all', 'manual-only', 'all'],
		['all', 'non-manual', 'all'],
		['all', 'all', 'all'],
	];

	it.each(CASES)('floor=%s, policy=%s → %s', (floor, policy, expected) => {
		expect(raisePolicyToFloor(policy, floor)).toBe(expected);
	});

	// Invariant: the result always meets the floor.
	it.each(CASES)('floor=%s, policy=%s result meets the floor', (floor, policy) => {
		expect(policyMeetsFloor(raisePolicyToFloor(policy, floor), floor)).toBe(true);
	});

	// A hand-edited Git file can carry any value. It must not throw.
	describe('with a value outside the enum', () => {
		const unknownValues = ['non_manual', null] as unknown as Policy[];

		it.each(unknownValues)('returns %s unchanged when the floor is off', (policy) => {
			expect(raisePolicyToFloor(policy, 'off')).toBe(policy);
		});

		it.each(unknownValues)('raises %s to non-manual under a production floor', (policy) => {
			expect(raisePolicyToFloor(policy, 'production')).toBe('non-manual');
		});

		it.each(unknownValues)('raises %s to all under an all floor', (policy) => {
			expect(raisePolicyToFloor(policy, 'all')).toBe('all');
		});
	});
});
