import { POLICY_VIOLATION_KIND, type PolicyViolation } from '@n8n/api-types';

import { parsePolicyRefusal, policyRefusalGuidance } from '../policy-refusal';

const gmailTrigger: PolicyViolation = {
	kind: POLICY_VIOLATION_KIND.nodeTypeUnavailable,
	checkId: 'node-type-availability',
	message: 'Node type "n8n-nodes-base.gmailTrigger" is blocked by an instance policy',
	subject: 'n8n-nodes-base.gmailTrigger',
	subjectType: 'nodeType',
	scope: 'instance',
};

function refusal(violations: unknown) {
	return Object.assign(new Error('Blocked by policy'), { isPolicyRefusal: true, violations });
}

describe('parsePolicyRefusal', () => {
	it('returns the violations of any kind, also one that n8n does not emit today', () => {
		const future = { kind: 'some-future-kind', checkId: 'future-check', message: 'Blocked' };

		expect(parsePolicyRefusal(refusal([gmailTrigger, future]))).toEqual([gmailTrigger, future]);
	});

	it.each([
		['an error without the refusal marker', Object.assign(new Error('x'), { violations: [{}] })],
		['a value that is not an object', 'Blocked by policy'],
	])('returns null for %s', (_, error) => {
		expect(parsePolicyRefusal(error)).toBeNull();
	});

	it.each([
		['without violations', refusal([]), []],
		['with violations that are not a list', refusal('Blocked'), []],
		[
			'with a malformed violation, keeping the valid ones',
			refusal([{ kind: 'node-type-unavailable' }, gmailTrigger]),
			[gmailTrigger],
		],
	])('returns the valid violations of a refusal %s', (_, error, expected) => {
		expect(parsePolicyRefusal(error)).toEqual(expected);
	});
});

describe('policyRefusalGuidance', () => {
	it('asks the user with alternatives for a restricted type', () => {
		const guidance = policyRefusalGuidance([gmailTrigger]);

		expect(guidance).toContain(
			'- Node type "n8n-nodes-base.gmailTrigger" (policy set on this instance)',
		);
		expect(guidance).toContain('Do not work around the policy.');
		expect(guidance).toContain('Offer up to 3 allowed alternatives');
	});

	it('takes the location from the typed fields, not from the message', () => {
		const guidance = policyRefusalGuidance([
			{ ...gmailTrigger, subjectType: 'credentialType', subject: 'gmailOAuth2', scope: 'project' },
		]);

		expect(guidance).toContain('- Credential type "gmailOAuth2" (policy set in this project)');
		expect(guidance).not.toContain('on this instance)');
	});

	it('names n8n as the owner of a policy that n8n manages', () => {
		const guidance = policyRefusalGuidance([{ ...gmailTrigger, managedBy: 'n8n' }]);

		expect(guidance).toContain('- Node type "n8n-nodes-base.gmailTrigger" (policy set by n8n)');
	});

	it('gives a kind without a user choice the base rule only, and adds the type guidance once', () => {
		const limit: PolicyViolation = {
			kind: POLICY_VIOLATION_KIND.executionLimit,
			checkId: 'execution-limit',
			message: 'The monthly execution limit is reached',
			scope: 'somewhere-new',
		};

		const limitOnly = policyRefusalGuidance([limit]);
		expect(limitOnly).toContain('- The monthly execution limit is reached\n');
		expect(limitOnly).toContain('Do not work around the policy.');
		expect(limitOnly).not.toContain('Offer up to 3 allowed alternatives');

		const mixed = policyRefusalGuidance([
			gmailTrigger,
			limit,
			{ ...gmailTrigger, subject: 'n8n-nodes-base.slack' },
		]);
		expect(mixed).toContain('- The monthly execution limit is reached');
		expect(mixed).toContain('- Node type "n8n-nodes-base.slack" (policy set on this instance)');
		expect(mixed.split('Offer up to 3 allowed alternatives')).toHaveLength(2);
	});
});
