import type { ImportPlan } from '../import-orchestrator';
import { ImportOrchestrator } from '../import-orchestrator';

function scope(matchingMode: string, stubIds: Array<[string, string]>): ImportPlan {
	return {
		input: { credentialRequest: { matchingMode } },
		credentialPlan: { stubIds: new Map(stubIds) },
	} as unknown as ImportPlan;
}

function reconcile(plans: ImportPlan[]) {
	const Orchestrator = ImportOrchestrator as unknown as new () => ImportOrchestrator;
	new Orchestrator()['reconcileCredentialStubs'](plans);
}

describe('stub ids of a missing credential that several project scopes use', () => {
	it('under id-only, keeps the source id in the first scope and gives each other scope a new id', () => {
		const [a, b, c] = [
			scope('id-only', [['cred', 'cred']]),
			scope('id-only', [['cred', 'cred']]),
			scope('id-only', [['cred', 'cred']]),
		];

		reconcile([a, b, c]);

		const ids = [a, b, c].map(({ credentialPlan }) => credentialPlan.stubIds.get('cred'));
		expect(ids[0]).toBe('cred');
		expect(new Set(ids).size).toBe(3);
	});

	it('leaves a credential that only one scope uses unchanged', () => {
		const [a, b] = [scope('id-only', [['x', 'x']]), scope('id-only', [['y', 'y']])];

		reconcile([a, b]);

		expect(a.credentialPlan.stubIds.get('x')).toBe('x');
		expect(b.credentialPlan.stubIds.get('y')).toBe('y');
	});

	it('leaves the ids of other matching modes unchanged', () => {
		const [a, b] = [
			scope('name-and-type', [['cred', 'new-a']]),
			scope('name-and-type', [['cred', 'new-b']]),
		];

		reconcile([a, b]);

		expect(a.credentialPlan.stubIds.get('cred')).toBe('new-a');
		expect(b.credentialPlan.stubIds.get('cred')).toBe('new-b');
	});
});
