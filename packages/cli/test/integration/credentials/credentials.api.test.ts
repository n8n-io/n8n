import { PostHogClient } from '@n8n/backend-services';
import {
	createTeamProject,
	linkUserToProject,
	randomCredentialPayload as payload,
	randomCredentialPayload,
	randomCredentialPayloadWithOauthTokenData,
	randomName,
	testDb,
} from '@n8n/backend-test-utils';
import { CREDENTIAL_DESCRIPTION_MAX_LENGTH, CREDENTIAL_DESCRIPTIONS_FLAG } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type { Project, User, ListQueryDb } from '@n8n/db';
import { CredentialsRepository, ProjectRepository, SharedCredentialsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { Scope } from '@sentry/node';
import * as a from 'assert';
import { Credentials } from 'n8n-core';
import {
	CREDENTIAL_BLANKING_VALUE,
	type ICredentialDataDecryptedObject,
	randomString,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	CredentialsService,
	PENDING_AUTHORIZATION_GRACE_MS,
} from '@/credentials/credentials.service';
import { PendingAuthorizationCleanupTask } from '@/credentials/pending-authorization-cleanup.task';
import { OauthService } from '@/oauth/oauth.service';
import { createCredentialsFromCredentialsEntity } from '@/credentials-helper';
import { CredentialsTester } from '@/services/credentials-tester.service';

import {
	decryptCredentialData,
	getCredentialById,
	saveCredential,
	shareCredentialWithProjects,
	shareCredentialWithUsers,
} from '../shared/db/credentials';
import {
	createAdmin,
	createChatUser,
	createManyUsers,
	createMember,
	createOwner,
} from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import { initCredentialsTypes, setupTestServer } from '../shared/utils';

// Vitest's asymmetric matchers are chai-based and rely on their `this` context, so they
// can't be destructured off `expect` (a bare `const { any } = expect` throws "Cannot read
// properties of undefined (reading '__flags')"). Wrap to call `expect.any` inline.
const any = (...args: Parameters<typeof expect.any>) => expect.any(...args);

const testServer = setupTestServer({
	endpointGroups: ['credentials'],
	enabledFeatures: ['feat:sharing'],
});

let owner: User;
let member: User;
let admin: User;
let secondMember: User;

let ownerPersonalProject: Project;
let memberPersonalProject: Project;
let teamProject: Project;

let authOwnerAgent: SuperAgentTest;
let authMemberAgent: SuperAgentTest;
let authAdminAgent: SuperAgentTest;

let projectRepository: ProjectRepository;
let sharedCredentialsRepository: SharedCredentialsRepository;

beforeAll(async () => {
	await initCredentialsTypes();
});

beforeEach(async () => {
	await testDb.truncate(['SharedCredentials', 'CredentialsEntity']);

	owner = await createOwner();
	member = await createMember();
	admin = await createAdmin();
	secondMember = await createMember();

	ownerPersonalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
		owner.id,
	);
	memberPersonalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
		member.id,
	);

	authOwnerAgent = testServer.authAgentFor(owner);
	authMemberAgent = testServer.authAgentFor(member);
	authAdminAgent = testServer.authAgentFor(admin);

	projectRepository = Container.get(ProjectRepository);
	sharedCredentialsRepository = Container.get(SharedCredentialsRepository);
});

type GetAllResponse = { body: { data: ListQueryDb.Credentials.WithOwnedByAndSharedWith[] } };

// ----------------------------------------
// GET /credentials - fetch all credentials
// ----------------------------------------
describe('GET /credentials', () => {
	test('should emit one `credentials-list-data-read` only when the data was requested', async () => {
		const first = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const second = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');
		const listEvents = () =>
			emitSpy.mock.calls.filter(([eventName]) => eventName === 'credentials-list-data-read');

		try {
			await authOwnerAgent.get('/credentials').expect(200);
			expect(listEvents()).toHaveLength(0);

			await authOwnerAgent.get('/credentials').query({ includeData: true }).expect(200);
			expect(listEvents()).toHaveLength(1);
			const [, payload] = listEvents()[0] as [
				string,
				{
					user: { id: string };
					credentialIds: string[];
					credentialCount: number;
					publicApi: boolean;
				},
			];
			expect(payload.user.id).toBe(owner.id);
			expect(payload.credentialIds).toEqual(expect.arrayContaining([first.id, second.id]));
			expect(payload.credentialCount).toBe(payload.credentialIds.length);
			expect(payload).toMatchObject({ chunk: 1, chunkCount: 1, publicApi: false });
		} finally {
			emitSpy.mockRestore();
		}
	});

	test('should return all creds for owner', async () => {
		const [{ id: savedOwnerCredentialId }, { id: savedMemberCredentialId }] = await Promise.all([
			saveCredential(randomCredentialPayload(), { user: owner, role: 'credential:owner' }),
			saveCredential(randomCredentialPayload(), { user: member, role: 'credential:owner' }),
		]);

		const response = await authOwnerAgent.get('/credentials');

		expect(response.statusCode).toBe(200);
		expect(response.body.data.length).toBe(2); // owner retrieved owner cred and member cred

		const savedCredentialsIds = [savedOwnerCredentialId, savedMemberCredentialId];
		response.body.data.forEach((credential: ListQueryDb.Credentials.WithOwnedByAndSharedWith) => {
			validateMainCredentialData(credential);
			expect('data' in credential).toBe(false);
			expect(savedCredentialsIds).toContain(credential.id);
			expect('isManaged' in credential).toBe(true);
		});
	});

	test('should return only own creds for member', async () => {
		const [member1, member2] = await createManyUsers(2, {
			role: { slug: 'global:member' },
		});

		const [savedCredential1] = await Promise.all([
			saveCredential(randomCredentialPayload(), { user: member1, role: 'credential:owner' }),
			saveCredential(randomCredentialPayload(), { user: member2, role: 'credential:owner' }),
		]);

		const response = await testServer.authAgentFor(member1).get('/credentials');

		expect(response.statusCode).toBe(200);
		expect(response.body.data.length).toBe(1); // member retrieved only own cred

		const [member1Credential] = response.body.data;

		validateMainCredentialData(member1Credential);
		expect(member1Credential.data).toBeUndefined();
		expect(member1Credential.id).toBe(savedCredential1.id);
	});

	test('should return only own creds for chat user', async () => {
		const [chatUser1, chatUser2] = await createManyUsers(2, {
			role: { slug: 'global:chatUser' },
		});

		const [savedCredential1] = await Promise.all([
			saveCredential(randomCredentialPayload(), { user: chatUser1, role: 'credential:owner' }),
			saveCredential(randomCredentialPayload(), { user: chatUser2, role: 'credential:owner' }),
		]);

		const response = await testServer.authAgentFor(chatUser1).get('/credentials');

		expect(response.statusCode).toBe(200);
		expect(response.body.data.length).toBe(1); // member retrieved only own cred

		const [chatUser1Credential] = response.body.data;

		validateMainCredentialData(chatUser1Credential);
		expect(chatUser1Credential.data).toBeUndefined();
		expect(chatUser1Credential.id).toBe(savedCredential1.id);
	});

	test('should return scopes when ?includeScopes=true', async () => {
		const [member1, member2] = await createManyUsers(2, {
			role: { slug: 'global:member' },
		});

		const teamProject = await createTeamProject(undefined, member1);
		await linkUserToProject(member2, teamProject, 'project:editor');

		const [savedCredential1, savedCredential2] = await Promise.all([
			saveCredential(randomCredentialPayload(), { project: teamProject, role: 'credential:owner' }),
			saveCredential(randomCredentialPayload(), { user: member2, role: 'credential:owner' }),
		]);

		await shareCredentialWithProjects(savedCredential2, [teamProject]);

		{
			const response = await testServer
				.authAgentFor(member1)
				.get('/credentials?includeScopes=true');

			expect(response.statusCode).toBe(200);
			expect(response.body.data.length).toBe(2);

			const creds = response.body.data as Array<Credentials & { scopes: Scope[] }>;
			const cred1 = creds.find((c) => c.id === savedCredential1.id)!;
			const cred2 = creds.find((c) => c.id === savedCredential2.id)!;

			// Team cred
			expect(cred1.id).toBe(savedCredential1.id);
			expect(cred1.scopes).toEqual(
				[
					'credential:connect',
					'credential:createEndUser',
					'credential:move',
					'credential:read',
					'credential:update',
					'credential:share',
					'credential:unshare',
					'credential:delete',
				].sort(),
			);

			// Shared cred
			expect(cred2.id).toBe(savedCredential2.id);
			expect(cred2.scopes).toEqual(['credential:connect', 'credential:read'].sort());
		}

		{
			const response = await testServer
				.authAgentFor(member2)
				.get('/credentials?includeScopes=true');

			expect(response.statusCode).toBe(200);
			expect(response.body.data.length).toBe(2);

			const creds = response.body.data as Array<Credentials & { scopes: Scope[] }>;
			const cred1 = creds.find((c) => c.id === savedCredential1.id)!;
			const cred2 = creds.find((c) => c.id === savedCredential2.id)!;

			// Team cred
			expect(cred1.id).toBe(savedCredential1.id);
			expect(cred1.scopes).toEqual([
				'credential:connect',
				'credential:delete',
				'credential:read',
				'credential:update',
			]);

			// Shared cred
			expect(cred2.id).toBe(savedCredential2.id);
			expect(cred2.scopes).toEqual(
				[
					'credential:connect',
					'credential:createEndUser',
					'credential:delete',
					'credential:move',
					'credential:read',
					'credential:share',
					'credential:unshare',
					'credential:update',
				].sort(),
			);
		}

		{
			const response = await testServer.authAgentFor(owner).get('/credentials?includeScopes=true');

			expect(response.statusCode).toBe(200);
			expect(response.body.data.length).toBe(2);

			const creds = response.body.data as Array<Credentials & { scopes: Scope[] }>;
			const cred1 = creds.find((c) => c.id === savedCredential1.id)!;
			const cred2 = creds.find((c) => c.id === savedCredential2.id)!;

			// Team cred
			expect(cred1.id).toBe(savedCredential1.id);
			expect(cred1.scopes).toEqual(
				[
					'credential:connect',
					'credential:create',
					'credential:createEndUser',
					'credential:delete',
					'credential:list',
					'credential:manageInstance',
					'credential:move',
					'credential:read',
					'credential:share',
					'credential:shareGlobally',
					'credential:unshare',
					'credential:update',
					'credential:use',
				].sort(),
			);

			// Shared cred
			expect(cred2.id).toBe(savedCredential2.id);
			expect(cred2.scopes).toEqual(
				[
					'credential:connect',
					'credential:create',
					'credential:createEndUser',
					'credential:delete',
					'credential:list',
					'credential:manageInstance',
					'credential:move',
					'credential:read',
					'credential:share',
					'credential:shareGlobally',
					'credential:unshare',
					'credential:update',
					'credential:use',
				].sort(),
			);
		}
	});

	test('should return data when ?includeData=true', async () => {
		// ARRANGE
		const [actor, otherMember] = await createManyUsers(2, {
			role: { slug: 'global:member' },
		});

		const teamProjectViewer = await createTeamProject(undefined);
		await linkUserToProject(actor, teamProjectViewer, 'project:viewer');
		const teamProjectEditor = await createTeamProject(undefined);
		await linkUserToProject(actor, teamProjectEditor, 'project:editor');

		const [
			// should have data
			ownedCredential,
			// should not have
			sharedCredential,
			// should not have data
			teamCredentialAsViewer,
			// should have data
			teamCredentialAsEditor,
		] = await Promise.all([
			saveCredential(randomCredentialPayload(), { user: actor, role: 'credential:owner' }),
			saveCredential(randomCredentialPayload(), { user: otherMember, role: 'credential:owner' }),
			saveCredential(randomCredentialPayload(), {
				project: teamProjectViewer,
				role: 'credential:owner',
			}),
			saveCredential(randomCredentialPayload(), {
				project: teamProjectEditor,
				role: 'credential:owner',
			}),
		]);
		await shareCredentialWithUsers(sharedCredential, [actor]);

		// ACT
		const response = await testServer
			.authAgentFor(actor)
			.get('/credentials')
			.query({ includeData: true });

		// ASSERT
		expect(response.statusCode).toBe(200);
		expect(response.body.data.length).toBe(4);

		const creds = response.body.data as Array<Credentials & { scopes: Scope[] }>;
		const ownedCred = creds.find((c) => c.id === ownedCredential.id)!;
		const sharedCred = creds.find((c) => c.id === sharedCredential.id)!;
		const teamCredAsViewer = creds.find((c) => c.id === teamCredentialAsViewer.id)!;
		const teamCredAsEditor = creds.find((c) => c.id === teamCredentialAsEditor.id)!;

		expect(ownedCred.id).toBe(ownedCredential.id);
		expect(ownedCred.data).toBeDefined();
		expect(ownedCred.scopes).toEqual(
			[
				'credential:connect',
				'credential:createEndUser',
				'credential:move',
				'credential:read',
				'credential:update',
				'credential:share',
				'credential:unshare',
				'credential:delete',
			].sort(),
		);

		expect(sharedCred.id).toBe(sharedCredential.id);
		expect(sharedCred.data).not.toBeDefined();
		expect(sharedCred.scopes).toEqual(['credential:connect', 'credential:read'].sort());

		expect(teamCredAsViewer.id).toBe(teamCredentialAsViewer.id);
		expect(teamCredAsViewer.data).not.toBeDefined();
		expect(teamCredAsViewer.scopes).toEqual(['credential:read'].sort());

		expect(teamCredAsEditor.id).toBe(teamCredentialAsEditor.id);
		expect(teamCredAsEditor.data).toBeDefined();
		expect(teamCredAsEditor.scopes).toEqual(
			['credential:connect', 'credential:read', 'credential:update', 'credential:delete'].sort(),
		);
	});

	test('should return data when ?includeData=true for owners', async () => {
		// ARRANGE
		const teamProjectViewer = await createTeamProject(undefined);

		const [
			// should have data
			ownedCredential,
			// should have data
			sharedCredential,
			// should have data
			teamCredentialAsViewer,
		] = await Promise.all([
			saveCredential(randomCredentialPayload(), { user: owner, role: 'credential:owner' }),
			saveCredential(randomCredentialPayload(), { user: member, role: 'credential:owner' }),
			saveCredential(randomCredentialPayloadWithOauthTokenData(), {
				project: teamProjectViewer,
				role: 'credential:owner',
			}),
		]);

		// ACT
		const response = await testServer
			.authAgentFor(owner)
			.get('/credentials')
			.query({ includeData: true });

		// ASSERT
		expect(response.statusCode).toBe(200);
		expect(response.body.data.length).toBe(3);

		const creds = response.body.data as Array<Credentials & { scopes: Scope[] }>;
		const ownedCred = creds.find((c) => c.id === ownedCredential.id)!;
		const sharedCred = creds.find((c) => c.id === sharedCredential.id)!;
		const teamCredAsViewer = creds.find((c) => c.id === teamCredentialAsViewer.id)!;

		expect(ownedCred.id).toBe(ownedCredential.id);
		expect(ownedCred.data).toBeDefined();
		expect(ownedCred.scopes).toEqual(
			[
				'credential:connect',
				'credential:create',
				'credential:createEndUser',
				'credential:delete',
				'credential:list',
				'credential:manageInstance',
				'credential:move',
				'credential:read',
				'credential:share',
				'credential:shareGlobally',
				'credential:unshare',
				'credential:update',
				'credential:use',
			].sort(),
		);

		expect(sharedCred.id).toBe(sharedCredential.id);
		expect(sharedCred.data).toBeDefined();
		expect(sharedCred.scopes).toEqual(
			[
				'credential:connect',
				'credential:create',
				'credential:createEndUser',
				'credential:delete',
				'credential:list',
				'credential:manageInstance',
				'credential:move',
				'credential:read',
				'credential:share',
				'credential:shareGlobally',
				'credential:unshare',
				'credential:update',
				'credential:use',
			].sort(),
		);

		expect(teamCredAsViewer.id).toBe(teamCredentialAsViewer.id);
		expect(teamCredAsViewer.data).toBeDefined();
		expect(
			(teamCredAsViewer.data as unknown as ICredentialDataDecryptedObject).oauthTokenData,
		).toBe(true);
		expect(teamCredAsViewer.scopes).toEqual(
			[
				'credential:connect',
				'credential:create',
				'credential:createEndUser',
				'credential:delete',
				'credential:list',
				'credential:manageInstance',
				'credential:move',
				'credential:read',
				'credential:share',
				'credential:shareGlobally',
				'credential:unshare',
				'credential:update',
				'credential:use',
			].sort(),
		);
	});

	describe('should return', () => {
		test('all credentials for owner', async () => {
			const { id: id1 } = await saveCredential(payload(), {
				user: owner,
				role: 'credential:owner',
			});
			const { id: id2 } = await saveCredential(payload(), {
				user: member,
				role: 'credential:owner',
			});

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.expect(200);

			expect(response.body.data).toHaveLength(2);

			response.body.data.forEach(validateCredentialWithNoData);

			const savedIds = [id1, id2].sort();
			const returnedIds = response.body.data.map((c) => c.id).sort();

			expect(savedIds).toEqual(returnedIds);
		});

		test('only own credentials for member', async () => {
			const firstMember = member;
			const secondMember = await createMember();

			const c1 = await saveCredential(payload(), { user: firstMember, role: 'credential:owner' });
			const c2 = await saveCredential(payload(), { user: secondMember, role: 'credential:owner' });

			const response: GetAllResponse = await testServer
				.authAgentFor(firstMember)
				.get('/credentials')
				.expect(200);

			expect(response.body.data).toHaveLength(1);

			const [firstMemberCred] = response.body.data;

			validateCredentialWithNoData(firstMemberCred);
			expect(firstMemberCred.id).toBe(c1.id);
			expect(firstMemberCred.id).not.toBe(c2.id);
		});
	});

	describe('filter', () => {
		test('should filter credentials by field: name - full match', async () => {
			const savedCred = await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query(`filter={ "name": "${savedCred.name}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(1);

			const [returnedCred] = response.body.data;

			expect(returnedCred.name).toBe(savedCred.name);

			const _response = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('filter={ "name": "Non-Existing Credential" }')
				.expect(200);

			expect(_response.body.data).toHaveLength(0);
		});

		test('should filter credentials by field: name - partial match', async () => {
			const savedCred = await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const partialName = savedCred.name.slice(3);

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query(`filter={ "name": "${partialName}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(1);

			const [returnedCred] = response.body.data;

			expect(returnedCred.name).toBe(savedCred.name);

			const _response = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('filter={ "name": "Non-Existing Credential" }')
				.expect(200);

			expect(_response.body.data).toHaveLength(0);
		});

		test('should filter credentials by field: type - full match', async () => {
			const savedCred = await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query(`filter={ "type": "${savedCred.type}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(1);

			const [returnedCred] = response.body.data;

			expect(returnedCred.type).toBe(savedCred.type);

			const _response = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('filter={ "type": "Non-Existing Credential" }')
				.expect(200);

			expect(_response.body.data).toHaveLength(0);
		});

		test('should filter credentials by field: type - partial match', async () => {
			const savedCred = await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const partialType = savedCred.type.slice(3);

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query(`filter={ "type": "${partialType}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(1);

			const [returnedCred] = response.body.data;

			expect(returnedCred.type).toBe(savedCred.type);

			const _response = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('filter={ "type": "Non-Existing Credential" }')
				.expect(200);

			expect(_response.body.data).toHaveLength(0);
		});

		test('should filter credentials by projectId', async () => {
			const credential = await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response1: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query(`filter={ "projectId": "${ownerPersonalProject.id}" }`)
				.expect(200);

			expect(response1.body.data).toHaveLength(1);
			expect(response1.body.data[0].id).toBe(credential.id);

			const response2 = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('filter={ "projectId": "Non-Existing Project ID" }')
				.expect(200);

			expect(response2.body.data).toHaveLength(0);
		});

		test('should return homeProject when filtering credentials by projectId', async () => {
			const project = await createTeamProject(undefined, member);
			const credential = await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			await shareCredentialWithProjects(credential, [project]);

			const response: GetAllResponse = await testServer
				.authAgentFor(member)
				.get('/credentials')
				.query(`filter={ "projectId": "${project.id}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(1);
			expect(response.body.data[0].homeProject).not.toBeNull();
		});

		test('should return all credentials in a team project that member is part of', async () => {
			const teamProjectWithMember = await createTeamProject('Team Project With member', owner);
			void (await linkUserToProject(member, teamProjectWithMember, 'project:editor'));
			await saveCredential(payload(), {
				project: teamProjectWithMember,
				role: 'credential:owner',
			});
			await saveCredential(payload(), {
				project: teamProjectWithMember,
				role: 'credential:owner',
			});
			const response: GetAllResponse = await testServer
				.authAgentFor(member)
				.get('/credentials')
				.query(`filter={ "projectId": "${teamProjectWithMember.id}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(2);
		});

		test('should return no credentials in a team project that member not is part of', async () => {
			const teamProjectWithoutMember = await createTeamProject(
				'Team Project Without member',
				owner,
			);

			await saveCredential(payload(), {
				project: teamProjectWithoutMember,
				role: 'credential:owner',
			});

			const response = await testServer
				.authAgentFor(member)
				.get('/credentials')
				.query(`filter={ "projectId": "${teamProjectWithoutMember.id}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(0);
		});

		test('should return only owned credentials when filtering by owner personal project id', async () => {
			// Create credential owned by `owner` and share it to `member`
			const ownerCredential = await saveCredential(payload(), {
				user: owner,
				role: 'credential:owner',
			});
			// Create credential owned by `member`
			const memberCredential = await saveCredential(payload(), {
				user: member,
				role: 'credential:owner',
			});

			await shareCredentialWithUsers(memberCredential, [owner]);

			// Simulate editing a workflow owned by `owner` so request credentials to their personal project
			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query(`filter={ "projectId": "${ownerPersonalProject.id}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(1);
			expect(response.body.data.map((credential) => credential.id)).toContain(ownerCredential.id);
		});

		test('should return only owned credentials when filtering by member personal project id', async () => {
			// Create credential owned by `member`
			const memberCredential = await saveCredential(payload(), {
				user: member,
				role: 'credential:owner',
			});

			// Create credential owned by `owner` and share it to `member`
			const ownerCredential = await saveCredential(payload(), {
				user: owner,
				role: 'credential:owner',
			});

			await shareCredentialWithUsers(ownerCredential, [member]);

			// Simulate editing a workflow owned by `owner` so request credentials to their personal project
			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query(`filter={ "projectId": "${memberPersonalProject.id}" }`)
				.expect(200);

			expect(response.body.data).toHaveLength(1);
			expect(response.body.data.map((credential) => credential.id)).toContain(memberCredential.id);
		});

		test('should not ignore the project filter when the request is done by an owner and also includes the scopes', async () => {
			const ownerCredential = await saveCredential(payload(), {
				user: owner,
				role: 'credential:owner',
			});
			// should not show up
			await saveCredential(payload(), { user: member, role: 'credential:owner' });

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query({
					filter: JSON.stringify({ projectId: ownerPersonalProject.id }),
					includeScopes: true,
				})
				.expect(200);

			expect(response.body.data).toHaveLength(1);
			expect(response.body.data[0].id).toBe(ownerCredential.id);
		});
	});

	describe('select', () => {
		test('should select credential field: id', async () => {
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('select=["id"]')
				.expect(200);

			expect(response.body).toEqual({
				data: [{ id: any(String) }, { id: any(String) }],
			});
		});

		test('should select credential field: name', async () => {
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('select=["name"]')
				.expect(200);

			expect(response.body).toEqual({
				data: [{ name: any(String) }, { name: any(String) }],
			});
		});

		test('should select credential field: type', async () => {
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response: GetAllResponse = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('select=["type"]')
				.expect(200);

			expect(response.body).toEqual({
				data: [{ type: any(String) }, { type: any(String) }],
			});
		});
	});

	describe('take', () => {
		test('should return n credentials or less, without skip', async () => {
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('take=2')
				.expect(200);

			expect(response.body.data).toHaveLength(2);

			response.body.data.forEach(validateCredentialWithNoData);

			const _response = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('take=1')
				.expect(200);

			expect(_response.body.data).toHaveLength(1);

			_response.body.data.forEach(validateCredentialWithNoData);
		});

		test('should return n credentials or less, with skip', async () => {
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const response = await testServer
				.authAgentFor(owner)
				.get('/credentials')
				.query('take=1&skip=1')
				.expect(200);

			expect(response.body.data).toHaveLength(1);

			response.body.data.forEach(validateCredentialWithNoData);
		});

		test('should page onlySharedWithMe results', async () => {
			const first = await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			const second = await saveCredential(payload(), { user: owner, role: 'credential:owner' });
			await shareCredentialWithUsers(first, [member]);
			await shareCredentialWithUsers(second, [member]);

			const page1 = await authMemberAgent
				.get('/credentials')
				.query({ onlySharedWithMe: true, take: 1, skip: 0 })
				.expect(200);
			const page2 = await authMemberAgent
				.get('/credentials')
				.query({ onlySharedWithMe: true, take: 1, skip: 1 })
				.expect(200);

			expect(page1.body.data).toHaveLength(1);
			expect(page2.body.data).toHaveLength(1);
			expect([page1.body.data[0].id, page2.body.data[0].id].sort()).toEqual(
				[first.id, second.id].sort(),
			);
		});
	});

	describe('includeGlobal', () => {
		test('should return global credentials to a member who is not shared on them', async () => {
			const own = await saveCredential(payload(), { user: member, role: 'credential:owner' });
			const global = await saveCredential(payload({ isGlobal: true }), {
				user: owner,
				role: 'credential:owner',
			});
			await saveCredential(payload(), { user: owner, role: 'credential:owner' });

			const without = await authMemberAgent.get('/credentials').expect(200);
			expect(without.body.data.map((c: { id: string }) => c.id)).toEqual([own.id]);

			const withGlobal = await authMemberAgent
				.get('/credentials')
				.query({ includeGlobal: true })
				.expect(200);
			expect(withGlobal.body.data.map((c: { id: string }) => c.id).sort()).toEqual(
				[own.id, global.id].sort(),
			);
			withGlobal.body.data.forEach(validateCredentialWithNoData);
		});

		// `take` bounds the whole page, globals included.
		test('should respect take when includeGlobal=true', async () => {
			await saveCredential(payload(), { user: member, role: 'credential:owner' });
			await saveCredential(payload(), { user: member, role: 'credential:owner' });
			await saveCredential(payload({ isGlobal: true }), { user: owner, role: 'credential:owner' });
			await saveCredential(payload({ isGlobal: true }), { user: owner, role: 'credential:owner' });

			const response = await authMemberAgent
				.get('/credentials')
				.query({ includeGlobal: true, take: 1 })
				.expect(200);

			expect(response.body.data).toHaveLength(1);
		});
	});
});

describe('POST /credentials', () => {
	test('should create cred', async () => {
		const payload = randomCredentialPayload();

		const response = await authMemberAgent.post('/credentials').send(payload);
		expect(response.statusCode).toBe(200);

		const { id, name, type, data: encryptedData, scopes } = response.body.data;

		expect(name).toBe(payload.name);
		expect(type).toBe(payload.type);
		expect(encryptedData).not.toBe(payload.data);

		expect(scopes).toEqual(
			[
				'credential:connect',
				'credential:createEndUser',
				'credential:delete',
				'credential:move',
				'credential:read',
				'credential:share',
				'credential:unshare',
				'credential:update',
			].sort(),
		);

		const credential = await getCredentialById(id);
		a.ok(credential);

		expect(credential.name).toBe(payload.name);
		expect(credential.type).toBe(payload.type);
		expect(await decryptCredentialData(credential)).toStrictEqual(payload.data);

		const sharedCredential = await Container.get(SharedCredentialsRepository).findOneOrFail({
			relations: { project: true, credentials: true },
			where: { credentialsId: credential.id },
		});

		expect(sharedCredential.project.id).toBe(memberPersonalProject.id);
		expect(sharedCredential.credentials.name).toBe(payload.name);
	});

	test('should create cred with uiContext parameter', async () => {
		const payload = { ...randomCredentialPayload(), uiContext: 'credentials_list' };

		const response = await authMemberAgent.post('/credentials').send(payload);

		expect(response.statusCode).toBe(200);

		const { id, name, type } = response.body.data;

		expect(name).toBe(payload.name);
		expect(type).toBe(payload.type);

		const credential = await getCredentialById(id);
		a.ok(credential);

		expect(credential.name).toBe(payload.name);
		expect(credential.type).toBe(payload.type);
	});

	test('should fail with invalid inputs', async () => {
		for (const invalidPayload of INVALID_PAYLOADS) {
			const response = await authOwnerAgent.post('/credentials').send(invalidPayload);
			expect(response.statusCode).toBe(400);
		}
	});

	test('should ignore ID in payload', async () => {
		const firstResponse = await authOwnerAgent
			.post('/credentials')
			.send({ id: '8', ...randomCredentialPayload() });

		expect(firstResponse.body.data.id).not.toBe('8');

		const secondResponse = await authOwnerAgent
			.post('/credentials')
			.send({ id: 8, ...randomCredentialPayload() });

		expect(secondResponse.body.data.id).not.toBe(8);
	});

	test('creates credential in personal project by default', async () => {
		//
		// ACT
		//
		const response = await authOwnerAgent.post('/credentials').send(randomCredentialPayload());

		//
		// ASSERT
		//
		await sharedCredentialsRepository.findOneByOrFail({
			projectId: ownerPersonalProject.id,
			credentialsId: response.body.data.id,
		});
	});

	test('creates credential in a specific project if the projectId is passed', async () => {
		//
		// ARRANGE
		//
		const project = await createTeamProject('Team Project', owner);

		//
		// ACT
		//
		const response = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), projectId: project.id });

		//
		// ASSERT
		//
		await sharedCredentialsRepository.findOneByOrFail({
			projectId: project.id,
			credentialsId: response.body.data.id,
		});
	});

	test('does not create the credential in a specific project if the user is not part of the project', async () => {
		//
		// ARRANGE
		//
		const project = await projectRepository.save(
			projectRepository.create({
				name: 'Team Project',
				type: 'team',
			}),
		);

		//
		// ACT
		//
		await authMemberAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), projectId: project.id })
			//
			// ASSERT
			//
			.expect(403, {
				code: 403,
				message: "You don't have the permissions to save the credential in this project.",
			});
	});

	test('should fail when viewer user tries to create credential in team project', async () => {
		const viewer = await createMember();
		teamProject = await createTeamProject(undefined, admin);
		await linkUserToProject(viewer, teamProject, 'project:viewer');

		const response = await testServer
			.authAgentFor(viewer)
			.post('/credentials')
			.send({ ...randomCredentialPayload(), projectId: teamProject.id });

		expect(response.statusCode).toBe(403);
		expect(response.body.message).toBe(
			"You don't have the permissions to save the credential in this project.",
		);
	});

	test('should allow viewer user to create credential in their personal project', async () => {
		const viewer = await createMember();
		teamProject = await createTeamProject(undefined, admin);
		await linkUserToProject(viewer, teamProject, 'project:viewer');

		const response = await testServer
			.authAgentFor(viewer)
			.post('/credentials')
			.send({ ...randomCredentialPayload() });

		expect(response.statusCode).toBe(200);
	});

	test('should fail when chat user tries to create credential in their personal project', async () => {
		const chatUser = await createChatUser();

		const response = await testServer
			.authAgentFor(chatUser)
			.post('/credentials')
			.send({ ...randomCredentialPayload() });

		expect(response.statusCode).toBe(403);
		expect(response.body.message).toBe(
			"You don't have the permissions to save the credential in this project.",
		);
	});

	test('should fail when member tries to create credential with isGlobal=true', async () => {
		const response = await authMemberAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), isGlobal: true });

		expect(response.statusCode).toBe(403);
		expect(response.body.message).toBe(
			'You do not have permission to create globally shared credentials',
		);
	});

	test('should allow owner to create credential with isGlobal=true', async () => {
		const response = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), isGlobal: true });

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: response.body.data.id,
		});
		expect(credential.isGlobal).toBe(true);
	});

	test('should allow member to create credential with isGlobal=false', async () => {
		const response = await authMemberAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), isGlobal: false });

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: response.body.data.id,
		});
		expect(credential.isGlobal).toBe(false);
	});

	test('should not allow chat user to create credential with isGlobal=false', async () => {
		const chatUser = await createChatUser();
		const response = await testServer
			.authAgentFor(chatUser)
			.post('/credentials')
			.send({ ...randomCredentialPayload(), isGlobal: false });

		expect(response.statusCode).toBe(403);
		expect(response.body.message).toBe(
			"You don't have the permissions to save the credential in this project.",
		);
	});

	test('should allow member to create credential without passing isGlobal', async () => {
		const payload = randomCredentialPayload();
		delete payload.isGlobal;

		const response = await authMemberAgent.post('/credentials').send(payload);

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: response.body.data.id,
		});
		expect(credential.isGlobal).toBe(false);
	});

	test('should not allow chat user to create credential without passing isGlobal', async () => {
		const chatUser = await createChatUser();
		const payload = randomCredentialPayload();
		delete payload.isGlobal;

		const response = await testServer.authAgentFor(chatUser).post('/credentials').send(payload);
		expect(response.statusCode).toBe(403);
		expect(response.body.message).toBe(
			"You don't have the permissions to save the credential in this project.",
		);
	});
});

describe('DELETE /credentials/:id', () => {
	test('should delete owned cred for owner', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent.delete(`/credentials/${savedCredential.id}`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({ data: true });

		const deletedCredential = await Container.get(CredentialsRepository).findOneBy({
			id: savedCredential.id,
		});

		expect(deletedCredential).toBeNull(); // deleted

		const deletedSharedCredential = await Container.get(SharedCredentialsRepository).findOneBy({});

		expect(deletedSharedCredential).toBeNull(); // deleted
	});

	test('should delete non-owned cred for owner', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent.delete(`/credentials/${savedCredential.id}`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({ data: true });

		const deletedCredential = await Container.get(CredentialsRepository).findOneBy({
			id: savedCredential.id,
		});

		expect(deletedCredential).toBeNull(); // deleted

		const deletedSharedCredential = await Container.get(SharedCredentialsRepository).findOneBy({});

		expect(deletedSharedCredential).toBeNull(); // deleted
	});

	test('should delete owned cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		const response = await authMemberAgent.delete(`/credentials/${savedCredential.id}`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({ data: true });

		const deletedCredential = await Container.get(CredentialsRepository).findOneBy({
			id: savedCredential.id,
		});

		expect(deletedCredential).toBeNull(); // deleted

		const deletedSharedCredential = await Container.get(SharedCredentialsRepository).findOneBy({});

		expect(deletedSharedCredential).toBeNull(); // deleted
	});

	test('should not delete non-owned cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authMemberAgent.delete(`/credentials/${savedCredential.id}`);

		expect(response.statusCode).toBe(403);

		const shellCredential = await Container.get(CredentialsRepository).findOneBy({
			id: savedCredential.id,
		});

		expect(shellCredential).toBeDefined(); // not deleted

		const deletedSharedCredential = await Container.get(SharedCredentialsRepository).findOneBy({});

		expect(deletedSharedCredential).toBeDefined(); // not deleted
	});

	test('should not delete non-owned but shared cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: secondMember,
			role: 'credential:owner',
		});

		await shareCredentialWithUsers(savedCredential, [member]);

		const response = await authMemberAgent.delete(`/credentials/${savedCredential.id}`);

		expect(response.statusCode).toBe(403);

		const shellCredential = await Container.get(CredentialsRepository).findOneBy({
			id: savedCredential.id,
		});

		expect(shellCredential).toBeDefined(); // not deleted

		const deletedSharedCredential = await Container.get(SharedCredentialsRepository).findOneBy({});

		expect(deletedSharedCredential).toBeDefined(); // not deleted
	});

	test('should fail if cred not found', async () => {
		const response = await authOwnerAgent.delete('/credentials/123');

		expect(response.statusCode).toBe(404);
	});
});

describe('PATCH /credentials/:id', () => {
	test('should update owned cred for owner', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const patchPayload = randomCredentialPayload();

		const response = await authOwnerAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(patchPayload);

		expect(response.statusCode).toBe(200);

		const { id, name, type, data: encryptedData, scopes } = response.body.data;

		expect(name).toBe(patchPayload.name);
		expect(type).toBe(patchPayload.type);

		expect(scopes).toEqual(
			[
				'credential:connect',
				'credential:create',
				'credential:createEndUser',
				'credential:delete',
				'credential:list',
				'credential:manageInstance',
				'credential:move',
				'credential:read',
				'credential:share',
				'credential:shareGlobally',
				'credential:unshare',
				'credential:update',
				'credential:use',
			].sort(),
		);

		expect(encryptedData).not.toBe(patchPayload.data);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({ id });

		expect(credential.name).toBe(patchPayload.name);
		expect(credential.type).toBe(patchPayload.type);
		expect(credential.data).not.toBe(patchPayload.data);

		const sharedCredential = await Container.get(SharedCredentialsRepository).findOneOrFail({
			relations: ['credentials'],
			where: { credentialsId: credential.id },
		});

		expect(sharedCredential.credentials.name).toBe(patchPayload.name); // updated
	});

	test('should update non-owned cred for owner', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});
		const patchPayload = randomCredentialPayload();

		const response = await authOwnerAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(patchPayload);

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: savedCredential.id,
		});

		expect(credential.name).toBe(patchPayload.name);
		expect(credential.type).toBe(patchPayload.type);

		const credentialObject = new Credentials(
			{ id: credential.id, name: credential.name },
			credential.type,
			credential.data,
		);
		expect(await credentialObject.getData()).toStrictEqual(patchPayload.data);

		const sharedCredential = await Container.get(SharedCredentialsRepository).findOneOrFail({
			relations: ['credentials'],
			where: { credentialsId: credential.id },
		});

		expect(sharedCredential.credentials.name).toBe(patchPayload.name); // updated
	});

	test('should update owned cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});
		const patchPayload = randomCredentialPayload();

		const response = await authMemberAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(patchPayload);

		expect(response.statusCode).toBe(200);

		const { id, name, type, data: encryptedData } = response.body.data;

		expect(name).toBe(patchPayload.name);
		expect(type).toBe(patchPayload.type);

		expect(encryptedData).not.toBe(patchPayload.data);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({ id });

		expect(credential.name).toBe(patchPayload.name);
		expect(credential.type).toBe(patchPayload.type);
		expect(credential.data).not.toBe(patchPayload.data);

		const sharedCredential = await Container.get(SharedCredentialsRepository).findOneOrFail({
			relations: ['credentials'],
			where: { credentialsId: credential.id },
		});

		expect(sharedCredential.credentials.name).toBe(patchPayload.name); // updated
	});

	test('should not update non-owned cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const patchPayload = randomCredentialPayload();

		const response = await authMemberAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(patchPayload);

		expect(response.statusCode).toBe(403);

		const shellCredential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: savedCredential.id,
		});

		expect(shellCredential.name).not.toBe(patchPayload.name); // not updated
	});

	test('should not update non-owned but shared cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: secondMember,
			role: 'credential:owner',
		});
		await shareCredentialWithUsers(savedCredential, [member]);
		const patchPayload = randomCredentialPayload();

		const response = await authMemberAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(patchPayload);

		expect(response.statusCode).toBe(403);

		const shellCredential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: savedCredential.id,
		});

		expect(shellCredential.name).not.toBe(patchPayload.name); // not updated
	});

	test('should update non-owned but shared cred for instance owner', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: secondMember,
			role: 'credential:owner',
		});
		await shareCredentialWithUsers(savedCredential, [owner]);
		const patchPayload = randomCredentialPayload();

		const response = await authOwnerAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(patchPayload);

		expect(response.statusCode).toBe(200);

		const shellCredential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: savedCredential.id,
		});

		expect(shellCredential.name).toBe(patchPayload.name); // updated
	});

	test('should not allow to overwrite oauthTokenData', async () => {
		// ARRANGE
		const credential = randomCredentialPayload();
		credential.data.oauthTokenData = { access_token: 'foo' };
		const savedCredential = await saveCredential(credential, {
			user: owner,
			role: 'credential:owner',
		});

		// ACT
		const patchPayload = {
			...credential,
			data: { accessToken: 'new', oauthTokenData: { access_token: 'bar' } },
		};
		await authOwnerAgent.patch(`/credentials/${savedCredential.id}`).send(patchPayload).expect(200);

		// ASSERT
		const response = await authOwnerAgent
			.get(`/credentials/${savedCredential.id}`)
			.query({ includeData: true })
			.expect(200);

		const { id } = response.body.data;

		expect(id).toBe(savedCredential.id);
		// was not overwritten
		const dbCredential = await getCredentialById(savedCredential.id);
		const unencryptedData = createCredentialsFromCredentialsEntity(dbCredential!);
		const decryptedData = await unencryptedData.getData();
		expect(decryptedData.oauthTokenData).toEqual(credential.data.oauthTokenData);

		// was overwritten
		expect(decryptedData.accessToken).toBe(patchPayload.data.accessToken);
	});

	test('should fail with invalid inputs', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		for (const invalidPayload of INVALID_PAYLOADS) {
			const response = await authOwnerAgent
				.patch(`/credentials/${savedCredential.id}`)
				.send(invalidPayload);

			expect(response.statusCode).toBe(400);
		}
	});

	test('should fail with a 404 if the credential does not exist and the actor has the global credential:update scope', async () => {
		const response = await authOwnerAgent.patch('/credentials/123').send(randomCredentialPayload());

		expect(response.statusCode).toBe(404);
	});

	test('should fail with a 404 if the credential does not exist and the actor does not have the global credential:update scope', async () => {
		const response = await authMemberAgent
			.patch('/credentials/123')
			.send(randomCredentialPayload());

		expect(response.statusCode).toBe(404);
	});

	test('should fail with a 400 is credential is managed', async () => {
		const { id } = await saveCredential(randomCredentialPayload({ isManaged: true }), {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent
			.patch(`/credentials/${id}`)
			.send(randomCredentialPayload());

		expect(response.statusCode).toBe(400);
	});

	test('should fail when member tries to change isGlobal value', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		const response = await authMemberAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send({ ...randomCredentialPayload(), isGlobal: true });

		expect(response.statusCode).toBe(403);
		expect(response.body.message).toBe(
			'You do not have permission to change global sharing for credentials',
		);
	});

	test('should allow owner to set isGlobal to true', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send({ ...randomCredentialPayload(), isGlobal: true });

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: savedCredential.id,
		});
		expect(credential.isGlobal).toBe(true);
	});

	test('should allow member to update credential with same isGlobal value', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload({ isGlobal: false }), {
			user: member,
			role: 'credential:owner',
		});

		const response = await authMemberAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send({ ...randomCredentialPayload(), isGlobal: false });

		expect(response.statusCode).toBe(200);
	});

	test('should allow member to update credential without passing isGlobal', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload({ isGlobal: false }), {
			user: member,
			role: 'credential:owner',
		});

		const payload = randomCredentialPayload();
		delete payload.isGlobal;

		const response = await authMemberAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(payload);

		expect(response.statusCode).toBe(200);
	});

	test('should create credential with isResolvable set to true', async () => {
		// End-user credentials are only available in team projects
		const teamProject = await createTeamProject(undefined, owner);
		const response = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), isResolvable: true, projectId: teamProject.id });

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: response.body.data.id,
		});
		expect(credential.isResolvable).toBe(true);
	});

	test('should create credential with isResolvable set to false', async () => {
		const response = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), isResolvable: false });

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: response.body.id,
		});
		expect(credential.isResolvable).toBe(false);
	});

	test('should default isResolvable to false when not provided', async () => {
		const payload = randomCredentialPayload();
		delete payload.isResolvable;

		const response = await authOwnerAgent.post('/credentials').send(payload);

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: response.body.id,
		});
		expect(credential.isResolvable).toBe(false);
	});

	test('should allow updating isResolvable field', async () => {
		// End-user credentials are only available in team projects
		const teamProject = await createTeamProject(undefined, owner);
		const savedCredential = await saveCredential(randomCredentialPayload({ isResolvable: false }), {
			project: teamProject,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send({ ...randomCredentialPayload(), isResolvable: true });

		expect(response.statusCode).toBe(200);

		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: savedCredential.id,
		});
		expect(credential.isResolvable).toBe(true);
	});

	test('should preserve isResolvable value when not provided in update', async () => {
		// Use saveCredential like the other tests
		const savedCredential = await saveCredential(randomCredentialPayload({ isResolvable: true }), {
			user: owner,
			role: 'credential:owner',
		});

		// Create a fresh payload for update without isResolvable
		const updatePayload = randomCredentialPayload();
		updatePayload.name = savedCredential.name; // Use same name to avoid conflicts
		delete updatePayload.isResolvable;

		const response = await authOwnerAgent
			.patch(`/credentials/${savedCredential.id}`)
			.send(updatePayload);

		expect(response.statusCode).toBe(200);

		// Verify isResolvable is preserved (should be false based on how saveCredential works with test DB)
		const credential = await Container.get(CredentialsRepository).findOneByOrFail({
			id: savedCredential.id,
		});

		// The controller preserves isResolvable when not provided, verified by controller tests
		// This integration test verifies the full flow works end-to-end
		expect(credential.isResolvable).toBe(true);
	});
});

describe('credential description', () => {
	beforeEach(() => {
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
			async (flag) => (flag === CREDENTIAL_DESCRIPTIONS_FLAG ? true : undefined),
		);
	});
	afterEach(() => {
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue(undefined);
	});
	const saveOwned = async () =>
		await saveCredential(randomCredentialPayload(), { user: owner, role: 'credential:owner' });

	const patchDescription = async (credentialId: string, description: unknown) =>
		await authOwnerAgent
			.patch(`/credentials/${credentialId}`)
			.send({ ...randomCredentialPayload(), description });

	test.each([false, undefined])(
		'ignores description writes and hides saved values when the flag is %s',
		async (enabled) => {
			const saved = await saveOwned();
			const description = 'Read-only reporting account';
			await patchDescription(saved.id, description);
			vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
				async (flag) => (flag === CREDENTIAL_DESCRIPTIONS_FLAG ? enabled : undefined),
			);

			for (const ignored of [null, 42, 'x'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH + 1)]) {
				const patched = await patchDescription(saved.id, ignored);
				expect(patched.statusCode).toBe(200);
				expect(patched.body.data).not.toHaveProperty('description');
				const stored = await Container.get(CredentialsRepository).findOneByOrFail({ id: saved.id });
				expect(stored.description).toBe(description);
			}

			const fetched = await authOwnerAgent.get(`/credentials/${saved.id}`);
			expect(fetched.statusCode).toBe(200);
			expect(fetched.body.data).not.toHaveProperty('description');
			for (const query of [{}, { select: JSON.stringify(['description']) }]) {
				const listed = await authOwnerAgent.get('/credentials').query(query);
				expect(listed.statusCode).toBe(200);
				expect(listed.body.data).toHaveLength(1);
				expect(listed.body.data[0]).toHaveProperty('name');
				expect(listed.body.data[0]).not.toHaveProperty('description');
			}

			vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
				async (flag) => (flag === CREDENTIAL_DESCRIPTIONS_FLAG ? true : undefined),
			);
			const restored = await authOwnerAgent.get(`/credentials/${saved.id}`);
			expect(restored.body.data.description).toBe(description);
		},
	);

	test.each([false, undefined])(
		'ignores invalid description input on create when the flag is %s',
		async (enabled) => {
			vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
				async (flag) => (flag === CREDENTIAL_DESCRIPTIONS_FLAG ? enabled : undefined),
			);
			const response = await authOwnerAgent
				.post('/credentials')
				.send({ ...randomCredentialPayload(), description: 42 });

			expect(response.statusCode).toBe(200);
			expect(response.body.data).not.toHaveProperty('description');
			const stored = await Container.get(CredentialsRepository).findOneByOrFail({
				id: response.body.data.id,
			});
			expect(stored.description).toBeNull();
		},
	);

	test('a PATCH writes a description and a later GET returns the same text', async () => {
		const saved = await saveOwned();
		const description = 'Read-only key for the reporting database. Do not use for writes.';

		const patched = await patchDescription(saved.id, description);
		expect(patched.statusCode).toBe(200);
		expect(patched.body.data.description).toBe(description);

		const fetched = await authOwnerAgent.get(`/credentials/${saved.id}`);
		expect(fetched.statusCode).toBe(200);
		expect(fetched.body.data.description).toBe(description);

		const listed = await authOwnerAgent.get('/credentials');
		expect(listed.statusCode).toBe(200);
		expect(listed.body.data).toContainEqual(expect.objectContaining({ id: saved.id, description }));
	});

	test('a PATCH that omits the field keeps the stored description', async () => {
		const saved = await saveOwned();
		const description = 'Sandbox account. Safe to write to.';
		await patchDescription(saved.id, description);

		const renamed = await authOwnerAgent
			.patch(`/credentials/${saved.id}`)
			.send(randomCredentialPayload());

		expect(renamed.statusCode).toBe(200);
		const fetched = await authOwnerAgent.get(`/credentials/${saved.id}`);
		expect(fetched.body.data.description).toBe(description);
	});

	test('a credential saved without a description reads back as null', async () => {
		const saved = await saveOwned();

		const fetched = await authOwnerAgent.get(`/credentials/${saved.id}`);

		expect(fetched.statusCode).toBe(200);
		expect(fetched.body.data.description).toBeNull();
	});

	test('a blank description is stored as null', async () => {
		const saved = await saveOwned();
		await patchDescription(saved.id, 'Temporary note');

		const cleared = await patchDescription(saved.id, '   ');

		expect(cleared.statusCode).toBe(200);
		expect(cleared.body.data.description).toBeNull();
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({ id: saved.id });
		expect(stored.description).toBeNull();
	});

	test('a description over the cap is rejected', async () => {
		const saved = await saveOwned();

		const response = await patchDescription(
			saved.id,
			'a'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH + 1),
		);

		expect(response.statusCode).toBe(400);
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({ id: saved.id });
		expect(stored.description).toBeNull();
	});

	test('a non-string description is rejected with a 400', async () => {
		const saved = await saveOwned();

		const response = await patchDescription(saved.id, 42);

		expect(response.statusCode).toBe(400);
	});

	test('both verbs reject the same over-cap value with the same message', async () => {
		const tooLong = 'a'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH + 1);
		const saved = await saveOwned();

		const created = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), description: tooLong });
		const patched = await patchDescription(saved.id, tooLong);

		expect(created.statusCode).toBe(400);
		expect(patched.statusCode).toBe(400);
		expect(patched.body.message).toBe(created.body.message);
	});

	test('a null description is accepted by both verbs and stored as null', async () => {
		const created = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), description: null });
		expect(created.statusCode).toBe(200);

		const patched = await patchDescription(created.body.data.id, null);

		expect(patched.statusCode).toBe(200);
		expect(patched.body.data.description).toBeNull();
	});

	test('both verbs apply the cap to the same character count', async () => {
		// zod 4.6 counts code points, as Postgres varchar does.
		const astral = '\u{1F600}'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH + 1);
		const saved = await saveOwned();

		const created = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), description: astral });
		const patched = await patchDescription(saved.id, astral);

		expect(patched.statusCode).toBe(created.statusCode);
		expect(created.statusCode).toBe(400);
	});

	test('a POST stores a trimmed description', async () => {
		const description = 'Sandbox account. Safe to write to.';

		const response = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), description: `  ${description}  ` });

		expect(response.statusCode).toBe(200);
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({
			id: response.body.data.id,
		});
		expect(stored.description).toBe(description);
	});

	test('a POST with a description over the cap is rejected', async () => {
		const response = await authOwnerAgent.post('/credentials').send({
			...randomCredentialPayload(),
			description: 'a'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH + 1),
		});

		expect(response.statusCode).toBe(400);
	});
});

describe('GET /credentials/new', () => {
	test('should return default name for new credential or its increment', async () => {
		const name = Container.get(GlobalConfig).credentials.defaultName;
		let tempName = name;

		for (let i = 0; i < 4; i++) {
			const response = await authOwnerAgent.get(`/credentials/new?name=${name}`);

			expect(response.statusCode).toBe(200);
			if (i === 0) {
				expect(response.body.data.name).toBe(name);
			} else {
				tempName = name + ' ' + (i + 1);
				expect(response.body.data.name).toBe(tempName);
			}
			await saveCredential(
				{ ...randomCredentialPayload(), name: tempName },
				{ user: owner, role: 'credential:owner' },
			);
		}
	});

	test('should return name from query for new credential or its increment', async () => {
		const name = 'special credential name';
		let tempName = name;

		for (let i = 0; i < 4; i++) {
			const response = await authOwnerAgent.get(`/credentials/new?name=${name}`);

			expect(response.statusCode).toBe(200);
			if (i === 0) {
				expect(response.body.data.name).toBe(name);
			} else {
				tempName = name + ' ' + (i + 1);
				expect(response.body.data.name).toBe(tempName);
			}
			await saveCredential(
				{ ...randomCredentialPayload(), name: tempName },
				{ user: owner, role: 'credential:owner' },
			);
		}
	});
});

describe('GET /credentials/:id', () => {
	test('should emit `credentials-data-read` only when the decrypted data is returned', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');
		const readEvents = () =>
			emitSpy.mock.calls.filter(([eventName]) => eventName === 'credentials-data-read');

		try {
			await authOwnerAgent.get(`/credentials/${savedCredential.id}`).expect(200);
			expect(readEvents()).toHaveLength(0);

			await authOwnerAgent
				.get(`/credentials/${savedCredential.id}`)
				.query({ includeData: true })
				.expect(200);
			expect(readEvents()).toEqual([
				[
					'credentials-data-read',
					{
						user: expect.objectContaining({ id: owner.id }),
						credentialType: savedCredential.type,
						credentialId: savedCredential.id,
						publicApi: false,
					},
				],
			]);
		} finally {
			emitSpy.mockRestore();
		}
	});

	test('should retrieve owned cred for owner', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		const firstResponse = await authOwnerAgent.get(`/credentials/${savedCredential.id}`);

		expect(firstResponse.statusCode).toBe(200);

		validateMainCredentialData(firstResponse.body.data);
		expect(firstResponse.body.data.data).toBeUndefined();

		const secondResponse = await authOwnerAgent
			.get(`/credentials/${savedCredential.id}`)
			.query({ includeData: true });

		validateMainCredentialData(secondResponse.body.data);
		expect(secondResponse.body.data.data).toBeDefined();
	});

	describe('without the sharing license', () => {
		// Team projects and shares stay in the database after the license ends. The
		// access middleware, the list and the pre-execution check keep honoring them,
		// so the detail endpoint must honor them too.
		beforeEach(() => {
			testServer.license.disable('feat:sharing');
		});

		test('should return a team project credential with data to a project editor', async () => {
			const project = await createTeamProject('Team', owner);
			await linkUserToProject(member, project, 'project:editor');
			const savedCredential = await saveCredential(randomCredentialPayload(), {
				project,
				role: 'credential:owner',
			});

			const response = await authMemberAgent
				.get(`/credentials/${savedCredential.id}`)
				.query({ includeData: true })
				.expect(200);

			validateMainCredentialData(response.body.data);
			expect(response.body.data.data).toBeDefined();
		});

		test('should return a team project credential without data to a project viewer', async () => {
			const project = await createTeamProject('Team', owner);
			await linkUserToProject(member, project, 'project:viewer');
			const savedCredential = await saveCredential(randomCredentialPayload(), {
				project,
				role: 'credential:owner',
			});

			const response = await authMemberAgent
				.get(`/credentials/${savedCredential.id}`)
				.query({ includeData: true })
				.expect(200);

			validateMainCredentialData(response.body.data);
			expect(response.body.data.data).toBeUndefined();
		});

		test('should return a credential shared with the user without data', async () => {
			const savedCredential = await saveCredential(randomCredentialPayload(), {
				user: owner,
				role: 'credential:owner',
			});
			await shareCredentialWithUsers(savedCredential, [member]);

			const response = await authMemberAgent
				.get(`/credentials/${savedCredential.id}`)
				.query({ includeData: true })
				.expect(200);

			validateMainCredentialData(response.body.data);
			expect(response.body.data.data).toBeUndefined();
		});

		test('should not return a credential the user has no access to', async () => {
			const savedCredential = await saveCredential(randomCredentialPayload(), {
				user: owner,
				role: 'credential:owner',
			});

			await authMemberAgent.get(`/credentials/${savedCredential.id}`).expect(403);
		});
	});

	test('should redact the data when `includeData:true` is passed', async () => {
		const credentialService = Container.get(CredentialsService);
		const redactSpy = vi.spyOn(credentialService, 'redact');
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent
			.get(`/credentials/${savedCredential.id}`)
			.query({ includeData: true });

		validateMainCredentialData(response.body.data);
		expect(response.body.data.data).toBeDefined();
		expect(redactSpy).toHaveBeenCalled();
	});

	test('should omit oauth data when `includeData:true` is passed', async () => {
		const credential = randomCredentialPayloadWithOauthTokenData();
		const savedCredential = await saveCredential(credential, {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent
			.get(`/credentials/${savedCredential.id}`)
			.query({ includeData: true });

		validateMainCredentialData(response.body.data);
		expect(response.body.data.data).toBeDefined();
		expect(response.body.data.data.oauthTokenData).toBe(true);
	});

	test('should retrieve owned cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		const firstResponse = await authMemberAgent.get(`/credentials/${savedCredential.id}`);

		expect(firstResponse.statusCode).toBe(200);

		validateMainCredentialData(firstResponse.body.data);
		expect(firstResponse.body.data.data).toBeUndefined();

		const secondResponse = await authMemberAgent
			.get(`/credentials/${savedCredential.id}`)
			.query({ includeData: true });

		expect(secondResponse.statusCode).toBe(200);

		validateMainCredentialData(secondResponse.body.data);
		expect(secondResponse.body.data.data).toBeDefined();
	});

	test('should retrieve non-owned cred for owner', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		const response1 = await authOwnerAgent.get(`/credentials/${savedCredential.id}`);

		expect(response1.statusCode).toBe(200);

		validateMainCredentialData(response1.body.data);
		expect(response1.body.data.data).toBeUndefined();

		const response2 = await authOwnerAgent
			.get(`/credentials/${savedCredential.id}`)
			.query({ includeData: true });

		expect(response2.statusCode).toBe(200);

		validateMainCredentialData(response2.body.data);
		expect(response2.body.data.data).toBeDefined();
	});

	test('should not retrieve non-owned cred for member', async () => {
		const savedCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authMemberAgent.get(`/credentials/${savedCredential.id}`);

		expect(response.statusCode).toBe(403);
		expect(response.body.data).toBeUndefined(); // owner's cred not returned
	});

	test('should return 404 if cred not found', async () => {
		const response = await authOwnerAgent.get('/credentials/789');
		expect(response.statusCode).toBe(404);

		const responseAbc = await authOwnerAgent.get('/credentials/abc');
		expect(responseAbc.statusCode).toBe(404);
	});
});

describe('pending authorization', () => {
	const createPending = async () => {
		const response = await authMemberAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), pendingAuthorization: true });
		expect(response.statusCode).toBe(200);
		return response.body.data.id as string;
	};

	const listedIds = async () => {
		const response = await authMemberAgent.get('/credentials');
		expect(response.statusCode).toBe(200);
		return response.body.data.map((c: { id: string }) => c.id);
	};

	test('should set the deadline on creation', async () => {
		const id = await createPending();

		const credential = await getCredentialById(id);
		a.ok(credential?.pendingAuthorizationExpiresAt);
		expect(credential.pendingAuthorizationExpiresAt.getTime() - Date.now()).toBeCloseTo(
			PENDING_AUTHORIZATION_GRACE_MS,
			-4,
		);
	});

	test('should leave it out of lists but keep it reachable by id', async () => {
		const id = await createPending();
		const visible = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		expect(await listedIds()).toEqual([visible.id]);

		const forProject = await authMemberAgent
			.get('/credentials/for-workflow')
			.query({ projectId: memberPersonalProject.id });
		expect(forProject.statusCode).toBe(200);
		expect(forProject.body.data.map((c: { id: string }) => c.id)).toEqual([visible.id]);

		const byId = await authMemberAgent.get(`/credentials/${id}`);
		expect(byId.statusCode).toBe(200);
		expect(byId.body.data.id).toBe(id);
	});

	test('should list it once a token is written', async () => {
		const id = await createPending();
		const credential = await getCredentialById(id);
		a.ok(credential);

		await Container.get(OauthService).encryptAndSaveData(credential, {
			oauthTokenData: { access_token: 'token' },
		});

		expect((await getCredentialById(id))?.pendingAuthorizationExpiresAt).toBeNull();
		expect(await listedIds()).toEqual([id]);
	});

	test('should stay pending when only client registration data is written', async () => {
		const id = await createPending();
		const credential = await getCredentialById(id);
		a.ok(credential);

		await Container.get(OauthService).encryptAndSaveData(credential, {
			clientId: 'registered-client',
			clientSecret: 'registered-secret',
		});

		expect((await getCredentialById(id))?.pendingAuthorizationExpiresAt).not.toBeNull();
		expect(await listedIds()).toEqual([]);
	});

	test('should reject the flag on end-user and instance credentials', async () => {
		const resolvable = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), pendingAuthorization: true, isResolvable: true });
		expect(resolvable.statusCode).toBe(400);

		const instance = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), pendingAuthorization: true, usageScope: 'instance' });
		expect(instance.statusCode).toBe(400);
	});

	test('should leave a pending global credential out of lists', async () => {
		const pendingGlobal = await authOwnerAgent
			.post('/credentials')
			.send({ ...randomCredentialPayload(), pendingAuthorization: true, isGlobal: true });
		expect(pendingGlobal.statusCode).toBe(200);

		const list = await authMemberAgent.get('/credentials').query({ includeGlobal: true });
		expect(list.statusCode).toBe(200);
		expect(list.body.data).toEqual([]);

		const forProject = await authMemberAgent
			.get('/credentials/for-workflow')
			.query({ projectId: memberPersonalProject.id });
		expect(forProject.statusCode).toBe(200);
		expect(forProject.body.data).toEqual([]);
	});

	test('should not count toward the next credential name', async () => {
		const name = randomCredentialPayload().name;
		await authMemberAgent.post('/credentials').send({
			...randomCredentialPayload(),
			name,
			pendingAuthorization: true,
		});

		const response = await authMemberAgent.get(`/credentials/new?name=${name}`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.name).toBe(name);
	});

	test('cleanup task should delete only credentials past their deadline', async () => {
		const expiredId = await createPending();
		const pendingId = await createPending();
		const regular = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});
		await Container.get(CredentialsRepository).update(expiredId, {
			pendingAuthorizationExpiresAt: new Date(Date.now() - 1000),
		});

		await Container.get(PendingAuthorizationCleanupTask).run();

		expect(await getCredentialById(expiredId)).toBeNull();
		expect(await getCredentialById(pendingId)).not.toBeNull();
		expect(await getCredentialById(regular.id)).not.toBeNull();
	});
});

describe('POST /credentials/test', () => {
	const mockCredentialsTester = mock<CredentialsTester>();
	Container.set(CredentialsTester, mockCredentialsTester);

	afterEach(() => {
		mockCredentialsTester.testCredentials.mockClear();
	});

	test('should test a credential with unredacted data', async () => {
		mockCredentialsTester.testCredentials.mockResolvedValue({
			status: 'OK',
			message: 'Credential tested successfully',
		});
		const credential = randomCredentialPayload();
		const savedCredential = await saveCredential(credential, {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent.post('/credentials/test').send({
			credentials: {
				id: savedCredential.id,
				type: savedCredential.type,
				data: credential.data,
			},
		});
		expect(response.statusCode).toBe(200);
		expect(mockCredentialsTester.testCredentials.mock.calls[0][0]).toEqual(owner.id);
		expect(mockCredentialsTester.testCredentials.mock.calls[0][1]).toBe(savedCredential.type);
		expect(mockCredentialsTester.testCredentials.mock.calls[0][2]).toEqual({
			id: savedCredential.id,
			name: '',
			type: savedCredential.type,
			data: credential.data,
			homeProject: expect.objectContaining({ id: ownerPersonalProject.id }),
		});
	});

	test('should test a credential with redacted data', async () => {
		mockCredentialsTester.testCredentials.mockResolvedValue({
			status: 'OK',
			message: 'Credential tested successfully',
		});
		const credential = randomCredentialPayload();
		const savedCredential = await saveCredential(credential, {
			user: owner,
			role: 'credential:owner',
		});

		const response = await authOwnerAgent.post('/credentials/test').send({
			credentials: {
				id: savedCredential.id,
				type: savedCredential.type,
				data: {
					accessToken: CREDENTIAL_BLANKING_VALUE,
				},
			},
		});
		expect(response.statusCode).toBe(200);
		expect(mockCredentialsTester.testCredentials.mock.calls[0][0]).toEqual(owner.id);
		expect(mockCredentialsTester.testCredentials.mock.calls[0][1]).toBe(savedCredential.type);
		expect(mockCredentialsTester.testCredentials.mock.calls[0][2]).toEqual({
			id: savedCredential.id,
			name: '',
			type: savedCredential.type,
			data: credential.data,
			homeProject: expect.objectContaining({ id: ownerPersonalProject.id }),
		});
	});

	test('should return only credentials shared with me when ?onlySharedWithMe=true (owner)', async () => {
		await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		const memberCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		await shareCredentialWithUsers(memberCredential, [owner]);

		let response;

		response = await authOwnerAgent.get('/credentials').query({ onlySharedWithMe: true });
		expect(response.statusCode).toBe(200);
		expect(response.body.data).toHaveLength(1);
		expect(response.body.data[0].id).toBe(memberCredential.id);
		expect(response.body.data[0].homeProject).not.toBeNull();

		response = await authMemberAgent.get('/credentials').query({ onlySharedWithMe: true });
		expect(response.statusCode).toBe(200);
		expect(response.body.data).toHaveLength(0);
	});

	test('should return only credentials shared with me when ?onlySharedWithMe=true (admin)', async () => {
		await saveCredential(randomCredentialPayload(), {
			user: admin,
			role: 'credential:owner',
		});

		await saveCredential(randomCredentialPayload(), {
			user: admin,
			role: 'credential:owner',
		});

		const memberCredential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		await shareCredentialWithUsers(memberCredential, [admin]);

		let response;

		response = await authAdminAgent.get('/credentials').query({ onlySharedWithMe: true });
		expect(response.statusCode).toBe(200);
		expect(response.body.data).toHaveLength(1);
		expect(response.body.data[0].id).toBe(memberCredential.id);
		expect(response.body.data[0].homeProject).not.toBeNull();

		response = await authMemberAgent.get('/credentials').query({ onlySharedWithMe: true });
		expect(response.statusCode).toBe(200);
		expect(response.body.data).toHaveLength(0);
	});

	test('should return only credentials shared with me when ?onlySharedWithMe=true (member)', async () => {
		await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		const ownerCredential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		await shareCredentialWithUsers(ownerCredential, [member]);

		let response;

		response = await authMemberAgent.get('/credentials').query({ onlySharedWithMe: true });

		expect(response.statusCode).toBe(200);

		expect(response.body.data).toHaveLength(1);
		expect(response.body.data[0].id).toBe(ownerCredential.id);
		expect(response.body.data[0].homeProject).not.toBeNull();

		response = await authOwnerAgent.get('/credentials').query({ onlySharedWithMe: true });

		expect(response.statusCode).toBe(200);

		expect(response.body.data).toHaveLength(0);
	});
});

const INVALID_PAYLOADS = [
	{
		type: randomName(),
		data: { accessToken: randomString(6, 16) },
	},
	{
		name: randomName(),
		data: { accessToken: randomString(6, 16) },
	},
	{
		name: randomName(),
		type: randomName(),
	},
	{},
	undefined,
];

function validateMainCredentialData(credential: ListQueryDb.Credentials.WithOwnedByAndSharedWith) {
	const { name, type, sharedWithProjects, homeProject, isManaged } = credential;

	expect(typeof name).toBe('string');
	expect(typeof type).toBe('string');
	expect(typeof isManaged).toBe('boolean');

	if (sharedWithProjects) {
		expect(Array.isArray(sharedWithProjects)).toBe(true);
	}

	if (homeProject) {
		const { id, type, name } = homeProject;

		expect(typeof id).toBe('string');
		expect(typeof name).toBe('string');
		expect(type).toBe('personal');
	}
}

function validateCredentialWithNoData(
	credential: ListQueryDb.Credentials.WithOwnedByAndSharedWith,
) {
	validateMainCredentialData(credential);

	expect('data' in credential).toBe(false);
}
