import type { ImportPlan } from '../import-orchestrator';
import { ImportOrchestrator } from '../import-orchestrator';

function scope(matchingMode: string, sourceIds: string[]): ImportPlan {
	return {
		input: { credentialRequest: { matchingMode, requirements: [] } },
		credentialPlan: { stubIds: new Map(sourceIds.map((id) => [id, id])) },
		blockingIssues: [],
	} as unknown as ImportPlan;
}

function reconcile(plans: ImportPlan[]) {
	const Orchestrator = ImportOrchestrator as unknown as new () => ImportOrchestrator;
	new Orchestrator()['reconcileCredentialStubs'](plans);
}

describe('missing credential that several project scopes use', () => {
	it('under id-only, blocks each scope after the first that creates the same credential', () => {
		const [a, b, c] = [
			scope('id-only', ['cred']),
			scope('id-only', ['cred']),
			scope('id-only', ['cred', 'other']),
		];

		reconcile([a, b, c]);

		expect(a.blockingIssues).toEqual([]);
		for (const plan of [b, c]) {
			expect(plan.blockingIssues).toEqual([
				expect.objectContaining({
					type: 'credential-unresolved',
					kind: 'not_found',
					reason: 'used-in-several-projects',
					sourceId: 'cred',
				}),
			]);
		}
	});

	it('under id-only, does not block credentials that only one scope creates', () => {
		const [a, b] = [scope('id-only', ['x']), scope('id-only', ['y'])];

		reconcile([a, b]);

		expect([...a.blockingIssues, ...b.blockingIssues]).toEqual([]);
	});

	it.each(['name-and-type', 'type-only'])('does not block under %s', (matchingMode) => {
		const [a, b] = [scope(matchingMode, ['cred']), scope(matchingMode, ['cred'])];

		reconcile([a, b]);

		expect([...a.blockingIssues, ...b.blockingIssues]).toEqual([]);
	});
});
