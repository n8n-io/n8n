import type { CredentialsFinderService, EventService } from '@n8n/backend-services';
import { CredentialsEntity, type User } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { compactDecrypt, decodeProtectedHeader, exportJWK, generateKeyPair } from 'jose';
import { mock } from 'vitest-mock-extended';

import { CredentialsExportService } from '../credentials-export.service';
import type { CredentialsService } from '../credentials.service';

function makeCredential(id: string, overrides: Partial<CredentialsEntity> = {}) {
	return Object.assign(new CredentialsEntity(), {
		id,
		name: `Credential ${id}`,
		type: 'connectorsGithubPatApi',
		data: 'encrypted',
		isManaged: false,
		...overrides,
	});
}

async function createRecipient() {
	const { publicKey, privateKey } = await generateKeyPair('ECDH-ES+A256KW', {
		crv: 'P-256',
		extractable: true,
	});
	const jwk = await exportJWK(publicKey);
	return {
		privateKey,
		publicJwk: { kty: 'EC' as const, crv: 'P-256' as const, x: jwk.x ?? '', y: jwk.y ?? '' },
	};
}

describe('CredentialsExportService', () => {
	const credentialsService = mock<CredentialsService>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	const eventService = mock<EventService>();
	const user = mock<User>({ id: 'user-1' });
	const service = new CredentialsExportService(
		credentialsService,
		credentialsFinderService,
		eventService,
	);
	const credentials = new Map([
		['a', makeCredential('a')],
		['b', makeCredential('b')],
	]);

	beforeEach(() => {
		vi.clearAllMocks();
		credentialsFinderService.findCredentialForUser.mockImplementation(
			async (id) => credentials.get(id) ?? null,
		);
		credentialsService.decryptOrFail.mockImplementation(async (credential) => ({
			token: `secret-${credential.id}`,
			baseUrl: 'https://api.github.com',
		}));
	});

	it('encrypts the data of each credential to the recipient key', async () => {
		const { privateKey, publicJwk } = await createRecipient();

		const result = await service.export(user, ['a', 'b', 'a'], publicJwk, { publicApi: 'other' });

		expect(result.map(({ id, name, type }) => ({ id, name, type }))).toEqual([
			{ id: 'a', name: 'Credential a', type: 'connectorsGithubPatApi' },
			{ id: 'b', name: 'Credential b', type: 'connectorsGithubPatApi' },
		]);
		expect(decodeProtectedHeader(result[0].jwe)).toMatchObject({
			alg: 'ECDH-ES+A256KW',
			enc: 'A256GCM',
		});
		const { plaintext } = await compactDecrypt(result[1].jwe, privateKey);
		expect(JSON.parse(new TextDecoder().decode(plaintext))).toEqual({
			token: 'secret-b',
			baseUrl: 'https://api.github.com',
		});
		expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith('a', user, [
			'credential:update',
		]);
	});

	it('emits one audit event per exported credential without the data', async () => {
		const { publicJwk } = await createRecipient();

		await service.export(user, ['a', 'b'], publicJwk, { publicApi: 'other', loginId: 'login-1' });

		expect(eventService.emit).toHaveBeenCalledTimes(2);
		expect(eventService.emit).toHaveBeenCalledWith('credentials-exported', {
			user,
			credentialType: 'connectorsGithubPatApi',
			credentialId: 'a',
			credentialName: 'Credential a',
			publicApi: 'other',
			loginId: 'login-1',
		});
		expect(JSON.stringify(eventService.emit.mock.calls)).not.toContain('secret-');
	});

	it('exports nothing when a credential is missing or not accessible', async () => {
		const { publicJwk } = await createRecipient();

		await expect(
			service.export(user, ['a', 'missing'], publicJwk, { publicApi: 'other' }),
		).rejects.toThrow(NotFoundError);

		expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		expect(eventService.emit).not.toHaveBeenCalled();
	});

	it('rejects a key that is not a valid P-256 point', async () => {
		await expect(
			service.export(
				user,
				['a'],
				{ kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA' },
				{ publicApi: 'other' },
			),
		).rejects.toThrow(BadRequestError);
		expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
	});

	it('rejects a managed credential', async () => {
		credentials.set('managed', makeCredential('managed', { isManaged: true }));
		const { publicJwk } = await createRecipient();

		await expect(
			service.export(user, ['managed'], publicJwk, { publicApi: 'other' }),
		).rejects.toThrow(BadRequestError);
	});
});
