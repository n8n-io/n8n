import { mock } from 'vitest-mock-extended';

import type { CredentialImporter } from '../../entities/credential/credential-importer';
import { ImportOrchestrator, type ImportPlan } from '../import-orchestrator';

function scope(projectId: string, pendingCreation = false): ImportPlan {
	return {
		input: {
			context: { user: { id: 'user' }, projectId },
			projectPendingCreation: pendingCreation,
			credentialRequest: { requirements: [] },
		},
		credentialPlan: { stubIds: new Map([['cred', `stub-${projectId}`]]) },
		blockingIssues: [],
	} as unknown as ImportPlan;
}

async function reconcile(credentialImporter: CredentialImporter, plans: ImportPlan[]) {
	// Only the credential importer takes part in reconcile.
	const Orchestrator = ImportOrchestrator as unknown as new (
		importer: CredentialImporter,
	) => ImportOrchestrator;
	const orchestrator = new Orchestrator(credentialImporter);
	await orchestrator['reconcileCredentialStubs'](plans);
}

describe('creator of a missing credential that several scopes use', () => {
	it('is the first scope that the user can share from, and the earlier scope applies after it', async () => {
		const credentialImporter = mock<CredentialImporter>();
		credentialImporter.canShareFrom.mockImplementation(
			async (_user, { projectId }) => projectId === 'B',
		);
		credentialImporter.unshareableStubs.mockResolvedValue([]);
		const [a, b] = [scope('A'), scope('B', true)];

		await reconcile(credentialImporter, [a, b]);

		expect(b.credentialPlan.stubIds.get('cred')).toBe('stub-B');
		expect(b.credentialPlan.sharedStubIds).toBeUndefined();
		expect(a.credentialPlan.stubIds.get('cred')).toBe('stub-B');
		expect([...(a.credentialPlan.sharedStubIds ?? [])]).toEqual(['cred']);
		expect(a.appliesAfterCreator).toBe(true);
		expect(b.appliesAfterCreator).toBeUndefined();
		expect(credentialImporter.unshareableStubs).toHaveBeenCalledWith(
			expect.anything(),
			{ projectId: 'A', pendingCreation: false },
			[{ sourceId: 'cred', ownerProjectId: 'B', ownerPendingCreation: true }],
		);
	});

	it('is the first scope when the user can share from it', async () => {
		const credentialImporter = mock<CredentialImporter>();
		credentialImporter.canShareFrom.mockResolvedValue(true);
		credentialImporter.unshareableStubs.mockResolvedValue([]);
		const [a, b] = [scope('A'), scope('B')];

		await reconcile(credentialImporter, [a, b]);

		expect(a.credentialPlan.sharedStubIds).toBeUndefined();
		expect(b.credentialPlan.stubIds.get('cred')).toBe('stub-A');
		expect(a.appliesAfterCreator).toBeUndefined();
		expect(b.appliesAfterCreator).toBeUndefined();
	});

	it('is the first scope when no scope qualifies, and the share check reports the block', async () => {
		const credentialImporter = mock<CredentialImporter>();
		credentialImporter.canShareFrom.mockResolvedValue(false);
		credentialImporter.unshareableStubs.mockResolvedValue(['cred']);
		const [a, b] = [scope('A'), scope('B')];

		await reconcile(credentialImporter, [a, b]);

		expect(b.credentialPlan.stubIds.get('cred')).toBe('stub-A');
		expect(b.blockingIssues).toEqual([
			expect.objectContaining({ type: 'credential-unresolved', reason: 'share-forbidden' }),
		]);
		expect(a.appliesAfterCreator).toBeUndefined();
	});
});

describe('write of a skill that several scopes use', () => {
	it('stays with the scope that applies first', () => {
		const write = () => ({
			skill: { id: 'skill', skill: { name: 'Skill' } },
			target: { projectId: null },
			usedBy: ['agent'],
		});
		const withSkill = (projectId: string, appliesAfterCreator?: true) =>
			({
				...scope(projectId),
				appliesAfterCreator,
				agentPlan: { issues: [], skills: { shared: [write()] } },
			}) as unknown as ImportPlan;
		const [a, b] = [withSkill('A', true), withSkill('B')];

		const Orchestrator = ImportOrchestrator as unknown as new () => ImportOrchestrator;
		new Orchestrator()['reconcileSkillWrites']([a, b]);

		expect(a.agentPlan?.skills?.shared).toEqual([]);
		expect(b.agentPlan?.skills?.shared).toHaveLength(1);
	});
});
