import { CredentialsFinderService } from '@n8n/backend-services';
import { createTeamProject, getPersonalProject, testDb } from '@n8n/backend-test-utils';
import { SharedCredentialsRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { createCredentials, shareCredentialWithProjects } from '@test-integration/db/credentials';
import { createMember, createOwner } from '@test-integration/db/users';

describe('Batch credential reads', () => {
	beforeAll(async () => await testDb.init());
	afterAll(async () => await testDb.terminate());

	it('matches individual reads for a member and an owner and retains the owning project', async () => {
		const finder = Container.get(CredentialsFinderService);
		const owner = await createOwner();
		const member = await createMember();
		const personal = await getPersonalProject(member);
		const team = await createTeamProject('Team', owner);
		const shared = await createCredentials(undefined, team);
		await shareCredentialWithProjects(shared, [personal]);
		const fixture = { name: 'Test', type: 'httpHeaderAuth', data: '' };
		const own = await createCredentials(fixture, personal);
		const other = await createCredentials(fixture, team);
		const global = await createCredentials({ ...fixture, isGlobal: true }, team);
		const instance = await createCredentials({
			...fixture,
			usageScope: 'instance',
			isGlobal: true,
		});
		const pending = await createCredentials(
			{ ...fixture, pendingAuthorizationExpiresAt: new Date() },
			personal,
		);
		const unowned = await createCredentials(fixture);
		await createCredentials(fixture, personal);

		const ids = [
			own.id,
			other.id,
			shared.id,
			global.id,
			instance.id,
			pending.id,
			unowned.id,
			'missing',
		];
		for (const user of [member, owner]) {
			const expected: string[] = [];
			for (const id of ids) {
				if (await finder.findCredentialForUser(id, user, ['credential:read'])) expected.push(id);
			}
			const found = await finder.findReadableCredentialsByIdsForUser(ids, user);
			expect(found.map(({ id }) => id).sort()).toEqual(expected.sort());
			expect(found.find(({ id }) => id === shared.id)?.shared).toContainEqual(
				expect.objectContaining({ projectId: team.id, role: 'credential:owner' }),
			);
		}

		await Container.get(SharedCredentialsRepository).delete({
			credentialsId: shared.id,
			projectId: personal.id,
		});
		const remaining = await finder.findReadableCredentialsByIdsForUser(
			[shared.id, global.id],
			member,
		);
		expect(remaining.map(({ id }) => id)).toEqual([global.id]);
	});
});
