import type { CredentialPayload } from '@n8n/backend-test-utils';
import {
	createTeamProject,
	linkUserToProject,
	randomCredentialPayload,
	testDb,
} from '@n8n/backend-test-utils';
import type { CredentialsEntity, Project, User } from '@n8n/db';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { CredentialsService } from '@/credentials/credentials.service';

import { saveCredential, shareCredentialWithProjects } from '../shared/db/credentials';
import { createAdmin, createMember, createOwner } from '../shared/db/users';
import { initCredentialsTypes } from '../shared/utils';

/**
 * `findCredentialAnAgentCanUse` checks one credential. Agents used to load
 * the user's credential list and the project and global lists, and search
 * them for the ID. This test compares both ways for every user, project and
 * credential, so the single lookup cannot give access that the lists did not.
 */

let service: CredentialsService;

/**
 * The lookup agents used before, as `AgentsCredentialProvider.findCredentialEntity`
 * did it: intersect the user's list with the project and global lists.
 */
async function findWithLists(credentialId: string, projectId: string, user?: User) {
	if (user) {
		const usable = await service.getCredentialsAUserCanUseInAWorkflow(user, {
			projectId,
			excludePersonalRoute: true,
			excludeResolvable: true,
		});
		if (!usable.some((c) => c.id === credentialId)) return null;
	}
	const projectCredentials = await service.findAllCredentialIdsForProject(projectId);
	const globalCredentials = await service.findAllGlobalCredentialIds();
	return (
		[...projectCredentials, ...globalCredentials].find(
			(c) => c.id === credentialId && !c.isResolvable,
		) ?? null
	);
}

beforeAll(async () => {
	await testDb.init();
	await initCredentialsTypes();
	service = Container.get(CredentialsService);
});

afterAll(async () => {
	await testDb.terminate();
});

it('finds the same credentials as the full lists, except ones waiting for OAuth', async () => {
	const owner = await createOwner();
	const admin = await createAdmin();
	const memberA = await createMember();
	const memberB = await createMember();

	const projects = Container.get(ProjectRepository);
	const personal = async (user: User) => await projects.getPersonalProjectForUserOrFail(user.id);
	const ownerPersonal = await personal(owner);
	const adminPersonal = await personal(admin);
	const memberAPersonal = await personal(memberA);
	const memberBPersonal = await personal(memberB);

	const teamP1 = await createTeamProject('P1');
	const teamP2 = await createTeamProject('P2');
	await linkUserToProject(memberA, teamP1, 'project:editor');
	await linkUserToProject(memberB, teamP2, 'project:viewer');

	const credentials: Array<{ id: string; label: string }> = [];
	// `saveCredential` copies every field, so a pending OAuth date gets stored too.
	const credential = async (
		label: string,
		project: Project,
		payload: Pick<
			Partial<CredentialsEntity>,
			'isGlobal' | 'isResolvable' | 'pendingAuthorizationExpiresAt'
		> = {},
	) => {
		const saved = await saveCredential(
			{ ...randomCredentialPayload(), ...payload, name: label } as CredentialPayload,
			{ project, role: 'credential:owner' },
		);
		credentials.push({ id: saved.id, label });
		return saved;
	};
	const pending = () => new Date(Date.now() + 60_000);

	await credential('P1', teamP1);
	await credential('P1 resolvable', teamP1, { isResolvable: true });
	await credential('P2', teamP2);
	const sharedIntoP1 = await credential('P2 shared into P1', teamP2);
	await shareCredentialWithProjects(sharedIntoP1, [teamP1]);
	const sharedIntoAPersonal = await credential('P2 shared into A personal', teamP2);
	await shareCredentialWithProjects(sharedIntoAPersonal, [memberAPersonal]);
	await credential('A personal', memberAPersonal);
	await credential('B personal', memberBPersonal);
	await credential('owner personal', ownerPersonal);
	await credential('admin personal', adminPersonal);
	await credential('P2 global', teamP2, { isGlobal: true });
	await credential('owner personal global', ownerPersonal, { isGlobal: true });
	await credential('owner personal global resolvable', ownerPersonal, {
		isGlobal: true,
		isResolvable: true,
	});
	await credential('P1 pending', teamP1, { pendingAuthorizationExpiresAt: pending() });
	await credential('A personal pending', memberAPersonal, {
		pendingAuthorizationExpiresAt: pending(),
	});
	await credential('P2 global pending', teamP2, {
		isGlobal: true,
		pendingAuthorizationExpiresAt: pending(),
	});

	const users = { none: undefined, owner, admin, memberA, memberB };
	const projectList = {
		ownerPersonal,
		adminPersonal,
		memberAPersonal,
		memberBPersonal,
		teamP1,
		teamP2,
	};

	let found = 0;
	const mismatches: object[] = [];
	for (const [userLabel, user] of Object.entries(users)) {
		for (const [projectLabel, { id: projectId }] of Object.entries(projectList)) {
			for (const { id, label } of [...credentials, { id: 'unknown', label: 'unknown' }]) {
				const expected = await findWithLists(id, projectId, user);
				const actual = await service.findCredentialAnAgentCanUse(id, projectId, user);
				if ((actual?.id ?? null) !== (expected?.id ?? null)) {
					mismatches.push({
						user: userLabel,
						project: projectLabel,
						credential: label,
						before: Boolean(expected),
						now: Boolean(actual),
					});
				}
				if (actual) found++;
			}
		}
	}
	// The one intended difference: without a request user, the project and
	// personal lists kept credentials that wait for OAuth. They have no token
	// yet, so the single lookup drops them. Any other difference fails here.
	const noLongerPending = (project: string, credential: string) => ({
		user: 'none',
		project,
		credential,
		before: true,
		now: false,
	});
	expect(mismatches).toEqual([
		noLongerPending('ownerPersonal', 'A personal pending'),
		noLongerPending('adminPersonal', 'A personal pending'),
		noLongerPending('memberAPersonal', 'A personal pending'),
		noLongerPending('teamP1', 'P1 pending'),
		noLongerPending('teamP2', 'P2 global pending'),
	]);
	// Guards against a setup in which no lookup finds anything.
	expect(found).toBeGreaterThan(20);
	// About a thousand lookups both ways. Alone this takes a few seconds; a full
	// parallel test run can push it past the default 10 s.
}, 60_000);
