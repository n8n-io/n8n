import type { CredentialPayload } from '@n8n/backend-test-utils';
import { randomName, testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { compactDecrypt, exportJWK, generateKeyPair } from 'jose';
import { randomString } from 'n8n-workflow';

import { affixRoleToSaveCredential } from '../shared/db/credentials';
import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import {
	addApiKey,
	createAdminWithApiKey,
	createMemberWithApiKey,
	createOwnerWithApiKey,
	createUser,
} from '../shared/db/users';
import type { SaveCredentialFunction, SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

let owner: User;
let member: User;
let authOwnerAgent: SuperAgentTest;
let saveCredential: SaveCredentialFunction;

const testServer = utils.setupTestServer({ endpointGroups: ['publicApi'] });

const credentialPayload = (): CredentialPayload => ({
	name: randomName(),
	type: 'githubApi',
	data: { accessToken: randomString(6, 16), server: 'https://api.github.com', user: 'octo' },
});

async function createRecipient() {
	const { publicKey, privateKey } = await generateKeyPair('ECDH-ES+A256KW', {
		crv: 'P-256',
		extractable: true,
	});
	return { privateKey, publicJwk: await exportJWK(publicKey) };
}

const globalRoleAgent = async (scopeSlugs: string[]) => {
	const role = await createCustomRoleWithScopeSlugs(scopeSlugs, { roleType: 'global' });
	const user = await createUser({ role });
	user.apiKeys = [await addApiKey(user)];
	return testServer.publicApiAgentFor(user);
};

beforeAll(async () => {
	owner = await createOwnerWithApiKey();
	member = await createMemberWithApiKey();
	authOwnerAgent = testServer.publicApiAgentFor(owner);
	saveCredential = affixRoleToSaveCredential('credential:owner');
	await utils.initCredentialsTypes();
});

beforeEach(async () => {
	await testDb.truncate(['SharedCredentials', 'CredentialsEntity']);
});

describe('POST /credentials/export', () => {
	test('exports the credential data encrypted to the recipient key', async () => {
		const payload = credentialPayload();
		const saved = await saveCredential(payload, { user: member });
		const { privateKey, publicJwk } = await createRecipient();

		const response = await authOwnerAgent
			.post('/credentials/export')
			.send({ ids: [saved.id], recipientPublicKey: publicJwk });

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual([
			{ id: saved.id, name: saved.name, type: 'githubApi', jwe: expect.any(String) },
		]);
		const { plaintext } = await compactDecrypt(response.body.data[0].jwe, privateKey);
		expect(JSON.parse(new TextDecoder().decode(plaintext))).toEqual(payload.data);
	});

	test('lets an admin export', async () => {
		const admin = await createAdminWithApiKey();
		const saved = await saveCredential(credentialPayload(), { user: owner });
		const { publicJwk } = await createRecipient();

		const response = await testServer
			.publicApiAgentFor(admin)
			.post('/credentials/export')
			.send({ ids: [saved.id], recipientPublicKey: publicJwk });

		expect(response.statusCode).toBe(200);
	});

	test.each([
		['an RSA key', { kty: 'RSA', n: 'AQAB', e: 'AQAB' }],
		['a P-384 key', { kty: 'EC', crv: 'P-384', x: 'AAAA', y: 'AAAA' }],
		['a key with a private member', { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA', d: 'AAAA' }],
		['a point that is not on the curve', { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA' }],
	])('rejects %s', async (_, recipientPublicKey) => {
		const saved = await saveCredential(credentialPayload(), { user: owner });

		const response = await authOwnerAgent
			.post('/credentials/export')
			.send({ ids: [saved.id], recipientPublicKey });

		expect(response.statusCode).toBe(400);
	});

	test('rejects an empty or too long list of IDs', async () => {
		const { publicJwk } = await createRecipient();

		for (const ids of [[], Array.from({ length: 101 }, (_, i) => `id-${i}`)]) {
			const response = await authOwnerAgent
				.post('/credentials/export')
				.send({ ids, recipientPublicKey: publicJwk });
			expect(response.statusCode).toBe(400);
		}
	});

	test('returns 404 and exports nothing when one credential does not exist', async () => {
		const saved = await saveCredential(credentialPayload(), { user: owner });
		const { publicJwk } = await createRecipient();

		const response = await authOwnerAgent
			.post('/credentials/export')
			.send({ ids: [saved.id, 'doesNotExist'], recipientPublicKey: publicJwk });

		expect(response.statusCode).toBe(404);
		expect(response.body.data).toBeUndefined();
	});

	test('returns 404 for a credential that the user cannot edit', async () => {
		const saved = await saveCredential(credentialPayload(), { user: member });
		const { publicJwk } = await createRecipient();
		const readOnlyAgent = await globalRoleAgent(['credential:export', 'credential:read']);
		const editorAgent = await globalRoleAgent(['credential:export', 'credential:update']);

		const denied = await readOnlyAgent
			.post('/credentials/export')
			.send({ ids: [saved.id], recipientPublicKey: publicJwk });
		const allowed = await editorAgent
			.post('/credentials/export')
			.send({ ids: [saved.id], recipientPublicKey: publicJwk });

		expect(denied.statusCode).toBe(404);
		expect(allowed.statusCode).toBe(200);
	});

	test('rejects an API key without the credential:export scope', async () => {
		const limitedOwner = await createOwnerWithApiKey({ scopes: ['credential:list'] });
		const saved = await saveCredential(credentialPayload(), { user: owner });
		const { publicJwk } = await createRecipient();

		const response = await testServer
			.publicApiAgentFor(limitedOwner)
			.post('/credentials/export')
			.send({ ids: [saved.id], recipientPublicKey: publicJwk });

		expect(response.statusCode).toBe(403);
	});

	test('rejects a member', async () => {
		const saved = await saveCredential(credentialPayload(), { user: member });
		const { publicJwk } = await createRecipient();

		const response = await testServer
			.publicApiAgentFor(member)
			.post('/credentials/export')
			.send({ ids: [saved.id], recipientPublicKey: publicJwk });

		expect(response.statusCode).toBe(403);
	});
});
