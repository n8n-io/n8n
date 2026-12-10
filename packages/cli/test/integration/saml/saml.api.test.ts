// Global mocks in test/setup-mocks.ts replace `node:fs` with vi auto-mocks,
// which breaks express view lookup in the SAML connection-test round-trip.
// Restore the real fs so the ACS handler can render its handlebars template.
vi.unmock('node:fs');

import { BLOCK_ACCESS_ASSIGNMENT, type SamlPreferences } from '@n8n/api-types';
import { type LocalServer, startServer } from '@n8n/backend-network/testing';
import {
	createTeamProject,
	getProjectRoleForUser,
	randomEmail,
	randomName,
	randomValidPassword,
} from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	AuthIdentity,
	AuthIdentityRepository,
	GLOBAL_MEMBER_ROLE,
	type Person,
	PersonRepository,
	type User,
	UserRepository,
	RoleRepository,
	RoleMappingRuleRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type express from 'express';
import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';

import { TEMPLATES_DIR } from '@/constants';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import {
	EC_TEST_CERTIFICATE,
	EC_TEST_PRIVATE_KEY,
	RSA_MISMATCHED_CERTIFICATE,
	RSA_TEST_CERTIFICATE,
	RSA_TEST_PRIVATE_KEY,
} from '@/modules/sso-saml/__tests__/saml-signing-test-fixtures';
import { SamlEmailNotVerifiedError } from '@/modules/sso-saml/errors/saml-email-not-verified.error';
import { setSamlLoginEnabled } from '@/modules/sso-saml/saml-helpers';
import { SamlService } from '@/modules/sso-saml/saml.service.ee';
import type { SamlUserAttributes } from '@/modules/sso-saml/types';
import {
	getCurrentAuthenticationMethod,
	setCurrentAuthenticationMethod,
} from '@/sso.ee/sso-helpers';
import { createHandlebarsEngine } from '@/utils/handlebars.util';

import { sampleConfig, sampleMetadata } from './sample-metadata';
import { createOwner, createUser, createUserShell } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';
import { changeEmailEndpoints } from '@test-integration/endpoint-groups/change-email';
import { meEndpoints } from '@test-integration/endpoint-groups/me';
import { samlEndpoints } from '@test-integration/endpoint-groups/saml';

let somePerson: Person;
let owner: Person;
let samlPerson: Person;
let authMemberAgent: SuperAgentTest;
let authOwnerAgent: SuperAgentTest;
let authSamlUserAgent: SuperAgentTest;

async function enableSaml(enable: boolean) {
	await setSamlLoginEnabled(enable);
}

async function attachSamlIdentity(user: User, providerId: string) {
	await Container.get(AuthIdentityRepository).save(AuthIdentity.create(user, providerId, 'saml'));
}

const testServer = utils.setupTestServer({
	endpointGroups: [meEndpoints, samlEndpoints, changeEmailEndpoints],
	enabledFeatures: ['feat:saml'],
});

const memberPassword = randomValidPassword();
const samlUserPassword = randomValidPassword();

beforeAll(async () => {
	owner = await createOwner();
	somePerson = await createUser({ password: memberPassword });
	samlPerson = await createUser({ password: samlUserPassword });
	await attachSamlIdentity(samlPerson, `saml-${samlPerson.id}`);
	authOwnerAgent = testServer.authAgentFor(owner);
	authMemberAgent = testServer.authAgentFor(somePerson);
	authSamlUserAgent = testServer.authAgentFor(samlPerson);
	Container.get(GlobalConfig).sso.saml.loginEnabled = true;
});

beforeEach(async () => await enableSaml(false));

describe('Instance owner', () => {
	describe('PATCH /me', () => {
		test('should succeed with valid inputs', async () => {
			await enableSaml(false);
			await authOwnerAgent
				.patch('/me')
				.send({
					email: owner.email,
					firstName: randomName(),
					lastName: randomName(),
				})
				.expect(200);
		});
	});

	describe('POST /change-email', () => {
		test('should throw BadRequestError if email is changed when SAML is enabled', async () => {
			await enableSaml(true);
			await authOwnerAgent
				.post('/change-email')
				.send({ email: randomEmail() })
				.expect(400, { code: 400, message: 'SAML user may not change their email' });
		});

		test('should allow a user with a SAML auth_identity to change email once SAML is disabled', async () => {
			// The SAML identity is still attached but inactive, so the SSO guard must pass.
			await enableSaml(false);
			const newEmail = randomEmail();

			await authSamlUserAgent
				.post('/change-email')
				.send({ email: newEmail, currentPassword: samlUserPassword })
				.expect(200);

			const refreshed = (await Container.get(PersonRepository).findById(samlPerson.id))!;
			expect(refreshed.email).toBe(newEmail);
			samlPerson.email = newEmail;
		});
	});

	describe('PATCH /me for a user with a SAML auth_identity', () => {
		test('should reject profile update while SAML is enabled', async () => {
			await enableSaml(true);
			await authSamlUserAgent
				.patch('/me')
				.send({
					email: samlPerson.email,
					firstName: 'NewFirst',
					lastName: samlPerson.lastName,
				})
				.expect(400, {
					code: 400,
					message: 'SAML user may not change their profile information',
				});
		});

		test('should allow profile update once SAML is disabled', async () => {
			await enableSaml(false);
			const newFirstName = randomName();
			const newLastName = randomName();

			await authSamlUserAgent
				.patch('/me')
				.send({
					email: samlPerson.email,
					firstName: newFirstName,
					lastName: newLastName,
				})
				.expect(200);

			const refreshed = (await Container.get(PersonRepository).findById(samlPerson.id))!;
			expect(refreshed.firstName).toBe(newFirstName);
			expect(refreshed.lastName).toBe(newLastName);
			samlPerson.firstName = newFirstName;
			samlPerson.lastName = newLastName;
		});
	});

	describe('PATCH /password', () => {
		test('should throw BadRequestError if password is changed when SAML is enabled', async () => {
			await enableSaml(true);
			await authMemberAgent
				.patch('/me/password')
				.send({
					currentPassword: memberPassword,
					newPassword: randomValidPassword(),
				})
				.expect(400, {
					code: 400,
					message: 'With SAML enabled, users need to use their SAML provider to change passwords',
				});
		});
	});

	describe('POST /sso/saml/config', () => {
		test('should post saml config', async () => {
			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					loginEnabled: true,
				})
				.expect(200);
			expect(getCurrentAuthenticationMethod()).toBe('saml');
		});

		test('should return 400 on invalid config', async () => {
			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					loginBinding: 'invalid',
				})
				.expect(400);
			expect(getCurrentAuthenticationMethod()).toBe('email');
		});
	});

	describe('POST /sso/saml/config/toggle', () => {
		test('should toggle saml as default authentication method', async () => {
			await enableSaml(true);
			expect(getCurrentAuthenticationMethod()).toBe('saml');

			await authOwnerAgent
				.post('/sso/saml/config/toggle')
				.send({
					loginEnabled: false,
				})
				.expect(200);
			expect(getCurrentAuthenticationMethod()).toBe('email');

			await authOwnerAgent
				.post('/sso/saml/config/toggle')
				.send({
					loginEnabled: true,
				})
				.expect(200);
			expect(getCurrentAuthenticationMethod()).toBe('saml');
		});
	});

	describe('POST /sso/saml/config/toggle', () => {
		test('should fail enable saml if default authentication is not email', async () => {
			await enableSaml(true);

			await authOwnerAgent
				.post('/sso/saml/config/toggle')
				.send({
					loginEnabled: false,
				})
				.expect(200);
			expect(getCurrentAuthenticationMethod()).toBe('email');

			await setCurrentAuthenticationMethod('ldap');
			expect(getCurrentAuthenticationMethod()).toBe('ldap');

			await authOwnerAgent
				.post('/sso/saml/config/toggle')
				.send({
					loginEnabled: true,
				})
				.expect(400);

			expect(getCurrentAuthenticationMethod()).toBe('ldap');
			await setCurrentAuthenticationMethod('saml');
		});
	});
});

describe('Check endpoint permissions', () => {
	beforeEach(async () => {
		await enableSaml(true);
	});

	describe('Owner', () => {
		test('should be able to access GET /sso/saml/metadata', async () => {
			await authOwnerAgent.get('/sso/saml/metadata').expect(200);
		});

		test('should be able to access GET /sso/saml/config', async () => {
			await authOwnerAgent.get('/sso/saml/config').expect(200);
		});

		test('should be able to access POST /sso/saml/config', async () => {
			await authOwnerAgent.post('/sso/saml/config').expect(200);
		});

		test('should be able to access POST /sso/saml/config/toggle', async () => {
			await authOwnerAgent.post('/sso/saml/config/toggle').expect(400);
		});

		test('should be able to access GET /sso/saml/acs', async () => {
			// Note that 401 here is coming from the missing SAML object,
			// not from not being able to access the endpoint, so this is expected!
			const response = await authOwnerAgent.get('/sso/saml/acs').expect(401);
			expect(response.text).toContain('SAML Authentication failed');
		});

		test('should be able to access POST /sso/saml/acs', async () => {
			// Note that 401 here is coming from the missing SAML object,
			// not from not being able to access the endpoint, so this is expected!
			const response = await authOwnerAgent.post('/sso/saml/acs').expect(401);
			expect(response.text).toContain('SAML Authentication failed');
		});

		test('should be able to access GET /sso/saml/initsso', async () => {
			await authOwnerAgent.get('/sso/saml/initsso').expect(200);
		});

		test('should be able to access POST /sso/saml/config/test', async () => {
			await authOwnerAgent
				.post('/sso/saml/config/test')
				.send({ metadata: sampleConfig.metadata })
				.expect(200);
		});
	});

	describe('Authenticated Member', () => {
		test('should be able to access GET /sso/saml/metadata', async () => {
			await authMemberAgent.get('/sso/saml/metadata').expect(200);
		});

		test('should NOT be able to access GET /sso/saml/config', async () => {
			await authMemberAgent.get('/sso/saml/config').expect(403);
		});

		test('should NOT be able to access POST /sso/saml/config', async () => {
			await authMemberAgent.post('/sso/saml/config').expect(403);
		});

		test('should NOT be able to access POST /sso/saml/config/toggle', async () => {
			await authMemberAgent.post('/sso/saml/config/toggle').expect(403);
		});

		test('should be able to access GET /sso/saml/acs', async () => {
			// Note that 401 here is coming from the missing SAML object,
			// not from not being able to access the endpoint, so this is expected!
			const response = await authMemberAgent.get('/sso/saml/acs').expect(401);
			expect(response.text).toContain('SAML Authentication failed');
		});

		test('should be able to access POST /sso/saml/acs', async () => {
			// Note that 401 here is coming from the missing SAML object,
			// not from not being able to access the endpoint, so this is expected!
			const response = await authMemberAgent.post('/sso/saml/acs').expect(401);
			expect(response.text).toContain('SAML Authentication failed');
		});

		test('should be able to access GET /sso/saml/initsso', async () => {
			await authMemberAgent.get('/sso/saml/initsso').expect(200);
		});

		test('should NOT be able to access POST /sso/saml/config/test', async () => {
			await authMemberAgent.post('/sso/saml/config/test').expect(403);
		});
	});
	describe('Non-Authenticated User', () => {
		test('should be able to access /sso/saml/metadata', async () => {
			await testServer.authlessAgent.get('/sso/saml/metadata').expect(200);
		});

		test('should NOT be able to access GET /sso/saml/config', async () => {
			await testServer.authlessAgent.get('/sso/saml/config').expect(401);
		});

		test('should NOT be able to access POST /sso/saml/config', async () => {
			await testServer.authlessAgent.post('/sso/saml/config').expect(401);
		});

		test('should NOT be able to access POST /sso/saml/config/toggle', async () => {
			await testServer.authlessAgent.post('/sso/saml/config/toggle').expect(401);
		});

		test('should be able to access GET /sso/saml/acs', async () => {
			// Note that 401 here is coming from the missing SAML object,
			// not from not being able to access the endpoint, so this is expected!
			const response = await testServer.authlessAgent.get('/sso/saml/acs').expect(401);
			expect(response.text).toContain('SAML Authentication failed');
		});

		test('should be able to access POST /sso/saml/acs', async () => {
			// Note that 401 here is coming from the missing SAML object,
			// not from not being able to access the endpoint, so this is expected!
			const response = await testServer.authlessAgent.post('/sso/saml/acs').expect(401);
			expect(response.text).toContain('SAML Authentication failed');
		});

		test('should be able to access GET /sso/saml/initsso', async () => {
			await testServer.authlessAgent.get('/sso/saml/initsso').expect(200);
		});

		test('should NOT be able to access POST /sso/saml/config/test', async () => {
			await testServer.authlessAgent.post('/sso/saml/config/test').expect(401);
		});
	});
});

describe('POST /sso/saml/config/test round-trip', () => {
	beforeAll(() => {
		// ACS renders handlebars templates; configure the engine on the test app.
		testServer.app.engine('handlebars', createHandlebarsEngine());
		testServer.app.set('view engine', 'handlebars');
		testServer.app.set('views', TEMPLATES_DIR);
	});

	beforeEach(async () => {
		await enableSaml(false);
		await Container.get(SamlService).reset();
	});

	test('embeds a test token in the RelayState when metadata is provided without saving', async () => {
		const response = await authOwnerAgent
			.post('/sso/saml/config/test')
			.send({ metadata: sampleConfig.metadata, loginBinding: 'redirect' })
			.expect(200);

		// Body is the IdP redirect URL; its RelayState query param must point at the
		// test return URL and include our opaque test token.
		const redirectUrl = new URL(response.body.data as string);
		const relayState = redirectUrl.searchParams.get('RelayState');
		expect(relayState).toBeTruthy();

		const relayStateUrl = new URL(relayState!);
		expect(relayStateUrl.pathname).toBe('/config/test/return');
		expect(relayStateUrl.searchParams.get('t')).toMatch(/^[0-9a-f]+$/);
	});

	test('ACS callback with the test token does not fail with "No IdP metadata configured"', async () => {
		// Prime the test config without persisting SAML preferences.
		const initResponse = await authOwnerAgent
			.post('/sso/saml/config/test')
			.send({ metadata: sampleConfig.metadata, loginBinding: 'redirect' })
			.expect(200);
		const relayState = new URL(initResponse.body.data as string).searchParams.get('RelayState')!;

		const acsResponse = await testServer.authlessAgent
			.post('/sso/saml/acs')
			.type('form')
			.send({ RelayState: relayState, SAMLResponse: 'invalid' })
			.expect(200);

		// The rendered failure template proves we handled this as a test-connection
		// flow (not a login auth error). The distinctive pre-fix error message
		// must not appear — cached metadata should have been consumed.
		expect(acsResponse.text).toContain('SAML Connection Test failed');
		expect(acsResponse.text).not.toContain('No IdP metadata configured');
	});

	test('ACS callback consumes the test token so a later lookup returns undefined', async () => {
		const initResponse = await authOwnerAgent
			.post('/sso/saml/config/test')
			.send({ metadata: sampleConfig.metadata, loginBinding: 'redirect' })
			.expect(200);
		const relayState = new URL(initResponse.body.data as string).searchParams.get('RelayState')!;
		const testId = new URL(relayState).searchParams.get('t')!;

		await testServer.authlessAgent
			.post('/sso/saml/acs')
			.type('form')
			.send({ RelayState: relayState, SAMLResponse: 'invalid' })
			.expect(200);

		// After the ACS callback, the cached metadata must be gone — confirming
		// the token is single-use.
		const consumed = await Container.get(SamlService).consumePendingTestConfig(testId);
		expect(consumed).toBeUndefined();
	});
});

// A real loopback HTTP server stands in for the IdP's metadata endpoint
describe('SAML metadata URL fetch (real HTTP round-trip)', () => {
	let metadataServer: LocalServer;
	let metadataServerUrl: string;
	let statusToServe: number;
	let bodyToServe: string;

	beforeAll(async () => {
		metadataServer = await startServer((_req, res) => {
			res.writeHead(statusToServe, { 'content-type': 'application/xml' });
			res.end(bodyToServe);
		});
		metadataServerUrl = `${metadataServer.url}/idp/metadata`;
	});

	afterAll(async () => await metadataServer.close());

	beforeEach(async () => {
		metadataServer.clear();
		statusToServe = 200;
		bodyToServe = sampleMetadata;
		await enableSaml(false);
		await Container.get(SamlService).reset();
	});

	test('fetchMetadataFromUrl returns the XML served over a real socket', async () => {
		const samlService = Container.get(SamlService);

		const xml = await samlService.fetchMetadataFromUrl(metadataServerUrl);

		expect(metadataServer.captured).toEqual(['/idp/metadata']);
		expect(xml).toBe(sampleMetadata);
	});

	test('POST /sso/saml/config with metadataUrl fetches and persists the metadata', async () => {
		await authOwnerAgent
			.post('/sso/saml/config')
			.send({
				...sampleConfig,
				metadata: '',
				metadataUrl: metadataServerUrl,
				loginEnabled: true,
			})
			.expect(200);

		expect(metadataServer.captured.length).toBeGreaterThanOrEqual(1);

		const samlService = Container.get(SamlService);
		expect(samlService.samlPreferences.metadataUrl).toBe(metadataServerUrl);
		expect(samlService.samlPreferences.metadata).toBe(sampleMetadata);
	});

	test('fetchMetadataFromUrl throws when the endpoint serves invalid metadata', async () => {
		bodyToServe = 'this is not SAML metadata';

		await expect(
			Container.get(SamlService).fetchMetadataFromUrl(metadataServerUrl),
		).rejects.toThrowError(BadRequestError);
		expect(metadataServer.captured).toEqual(['/idp/metadata']);
	});
});

describe('Signing key configuration via API', () => {
	const originalEnv = process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;

	afterEach(() => {
		if (originalEnv !== undefined) {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = originalEnv;
		} else {
			delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;
		}
	});

	describe('POST /sso/saml/config with signing keys', () => {
		test('should reject signing keys when feature flag is disabled', async () => {
			delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;

			const response = await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(400);

			expect(response.body.message).toContain('SAML request signing is not enabled');
		});

		test('should accept valid RSA signing key pair', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(200);
		});

		test('should accept valid EC signing key pair', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: EC_TEST_PRIVATE_KEY,
					signingCertificate: EC_TEST_CERTIFICATE,
				})
				.expect(200);
		});

		test('should reject mismatched key and certificate', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			const response = await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					authnRequestsSigned: true,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_MISMATCHED_CERTIFICATE,
				})
				.expect(400);

			expect(response.body.message).toContain('do not match');
		});

		test('should reject invalid PEM private key format', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			const response = await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: 'not-a-valid-pem-key',
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(400);

			expect(response.body.message).toContain('Invalid signing private key format');
		});

		test('should reject invalid PEM certificate format', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			const response = await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: 'not-a-valid-pem-cert',
				})
				.expect(400);

			expect(response.body.message).toContain('Invalid signing certificate format');
		});

		test('should require both key and cert when authnRequestsSigned is true', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			// Clear any signing keys stored from prior tests
			const samlService = Container.get(SamlService);
			type PrivatePrefs = { _samlPreferences: SamlPreferences };
			(samlService as unknown as PrivatePrefs)._samlPreferences.signingPrivateKey = undefined;
			(samlService as unknown as PrivatePrefs)._samlPreferences.signingCertificate = undefined;

			const response = await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					authnRequestsSigned: true,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
				})
				.expect(400);

			expect(response.body.message).toContain(
				'Both signingPrivateKey and signingCertificate are required',
			);
		});
	});

	describe('GET /sso/saml/config after setting signing keys', () => {
		test('should return redacted private key and plaintext certificate after POST', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			// POST the config with signing keys
			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(200);

			// GET the config back (response is wrapped in { data: ... })
			const response = await authOwnerAgent.get('/sso/saml/config').expect(200);
			const config = response.body.data;

			// Private key should be redacted with the blanking value, never plaintext
			expect(config.signingPrivateKey).toBe(CREDENTIAL_BLANKING_VALUE);

			// Certificate should be returned in plaintext (it's public data)
			expect(config.signingCertificate).toBe(RSA_TEST_CERTIFICATE);
		});

		test('should return redacted EC private key and plaintext certificate after POST', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: EC_TEST_PRIVATE_KEY,
					signingCertificate: EC_TEST_CERTIFICATE,
				})
				.expect(200);

			const response = await authOwnerAgent.get('/sso/saml/config').expect(200);
			const config = response.body.data;

			expect(config.signingPrivateKey).toBe(CREDENTIAL_BLANKING_VALUE);
			expect(config.signingCertificate).toBe(EC_TEST_CERTIFICATE);
		});

		test('should not return signing fields when none were set', async () => {
			// Clear any previously stored signing keys from prior tests
			const samlService = Container.get(SamlService);
			type PrivatePrefs = { _samlPreferences: SamlPreferences };
			(samlService as unknown as PrivatePrefs)._samlPreferences.signingPrivateKey = undefined;
			(samlService as unknown as PrivatePrefs)._samlPreferences.signingCertificate = undefined;

			// POST config without signing keys
			await authOwnerAgent.post('/sso/saml/config').send(sampleConfig).expect(200);

			const response = await authOwnerAgent.get('/sso/saml/config').expect(200);
			const config = response.body.data;

			// Fields should not be present (JSON.stringify drops undefined values)
			expect(config.signingPrivateKey).toBeUndefined();
			expect(config.signingCertificate).toBeUndefined();
		});
	});

	describe('POST + GET round-trip preserves decryptability', () => {
		test('should allow service to decrypt RSA key after API round-trip', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(200);

			const samlService = Container.get(SamlService);
			// @ts-expect-error -- accessing private method for testing
			const decryptedKey = await samlService.getDecryptedSigningPrivateKey();
			expect(decryptedKey).toBe(RSA_TEST_PRIVATE_KEY);
		});

		test('should allow service to decrypt EC key after API round-trip', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: EC_TEST_PRIVATE_KEY,
					signingCertificate: EC_TEST_CERTIFICATE,
				})
				.expect(200);

			const samlService = Container.get(SamlService);
			// @ts-expect-error -- accessing private method for testing
			const decryptedKey = await samlService.getDecryptedSigningPrivateKey();
			expect(decryptedKey).toBe(EC_TEST_PRIVATE_KEY);
		});

		test('should clear signing key when empty string is sent via POST', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			// POST with real key
			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(200);

			// Verify key is stored
			const samlService = Container.get(SamlService);
			// @ts-expect-error -- accessing private method for testing
			expect(await samlService.getDecryptedSigningPrivateKey()).toBe(RSA_TEST_PRIVATE_KEY);

			// Clear both fields
			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: '',
					signingCertificate: '',
				})
				.expect(200);

			// Key should be cleared
			// @ts-expect-error -- accessing private method for testing
			expect(await samlService.getDecryptedSigningPrivateKey()).toBeUndefined();
			expect(samlService.samlPreferences.signingCertificate).toBeUndefined();

			// GET should not return signing fields
			const response = await authOwnerAgent.get('/sso/saml/config').expect(200);
			expect(response.body.data.signingPrivateKey).toBeUndefined();
			expect(response.body.data.signingCertificate).toBeUndefined();
		});

		test('should preserve existing key when POST sends back blanking value', async () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			// POST with real key
			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(200);

			// Simulate UI round-trip: GET returns blanking value, UI sends it back in POST
			await authOwnerAgent
				.post('/sso/saml/config')
				.send({
					...sampleConfig,
					signingPrivateKey: CREDENTIAL_BLANKING_VALUE,
					signingCertificate: RSA_TEST_CERTIFICATE,
				})
				.expect(200);

			// Key should still be decryptable to original value
			const samlService = Container.get(SamlService);
			// @ts-expect-error -- accessing private method for testing
			const decryptedKey = await samlService.getDecryptedSigningPrivateKey();
			expect(decryptedKey).toBe(RSA_TEST_PRIVATE_KEY);
		});
	});
});

describe('SAML email validation', () => {
	let samlService: SamlService;

	beforeAll(async () => {
		samlService = Container.get(SamlService);
	});

	describe('handleSamlLogin', () => {
		test('should throw BadRequestError for invalid email format', async () => {
			// Mock getAttributesFromLoginResponse to return invalid email
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: {
					email: 'invalid-email-format',
					firstName: 'John',
					lastName: 'Doe',
					userPrincipalName: 'john.doe',
					n8nInstanceRole: 'n8n_instance_role',
				},
				raw: {},
			});

			const mockRequest = {} as express.Request;

			const promise = samlService.handleSamlLogin(mockRequest, 'post');
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid email format');
		});

		test.each([['not-an-email'], ['@missinglocal.com'], ['missing@.com'], ['spaces in@email.com']])(
			'should throw BadRequestError for invalid email <%s>',
			async (invalidEmail) => {
				vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
					mapped: {
						email: invalidEmail,
						firstName: 'John',
						lastName: 'Doe',
						userPrincipalName: 'john.doe',
						n8nInstanceRole: 'n8n_instance_role',
					},
					raw: {},
				});

				const mockRequest = {} as express.Request;

				const promise = samlService.handleSamlLogin(mockRequest, 'post');
				await expect(promise).rejects.toThrow(BadRequestError);
				await expect(promise).rejects.toThrow('Invalid email format');
			},
		);

		test.each([
			['user@example.com'],
			['test.email@domain.org'],
			['user+tag@example.com'],
			['user123@test-domain.com'],
		])('should handle valid email <%s> successfully', async (validEmail) => {
			const mockRequest = {} as express.Request;

			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: {
					email: validEmail,
					firstName: 'John',
					lastName: 'Doe',
					userPrincipalName: 'john.doe',
					n8nInstanceRole: 'n8n_instance_role',
				},
				raw: {},
			});

			// Should not throw an error for valid emails
			const result = await samlService.handleSamlLogin(mockRequest, 'post');
			expect(result).toBeDefined();
			expect(result.attributes.email).toBe(validEmail);
		});

		test('should convert email to lowercase before validation', async () => {
			const upperCaseEmail = 'USER@EXAMPLE.COM';

			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: {
					email: upperCaseEmail,
					firstName: 'John',
					lastName: 'Doe',
					userPrincipalName: 'john.doe',
					n8nInstanceRole: 'n8n_instance_role',
				},
				raw: {},
			});

			const mockRequest = {} as express.Request;

			// Should not throw an error as the email is valid when converted to lowercase
			const result = await samlService.handleSamlLogin(mockRequest, 'post');
			expect(result).toBeDefined();
			expect(result.attributes.email).toBe(upperCaseEmail); // Original email should be preserved in attributes
		});
	});
});

describe('SAML SSO provisioning', () => {
	let samlService: SamlService;
	let roleMappingRuleRepository: RoleMappingRuleRepository;
	let roleRepository: RoleRepository;
	let personRepository: PersonRepository;
	let savedProvisioningConfig: unknown;

	beforeAll(async () => {
		samlService = Container.get(SamlService);
		roleMappingRuleRepository = Container.get(RoleMappingRuleRepository);
		roleRepository = Container.get(RoleRepository);
		personRepository = Container.get(PersonRepository);
		await Container.get(ProvisioningService).init();
	});

	beforeEach(() => {
		const provisioningService = Container.get(ProvisioningService);
		// @ts-expect-error - provisioningConfig is private
		savedProvisioningConfig = { ...provisioningService.provisioningConfig };
		// @ts-expect-error - provisioningConfig is private
		provisioningService.provisioningConfig.scopesUseExpressionMapping = true;
	});

	afterEach(async () => {
		const provisioningService = Container.get(ProvisioningService);
		// @ts-expect-error - provisioningConfig is private
		provisioningService.provisioningConfig = { ...savedProvisioningConfig };

		await roleMappingRuleRepository.delete({});
	});

	it('should provision instance role via expression mapping', async () => {
		const adminRole = await roleRepository.findOneOrFail({ where: { slug: 'global:admin' } });
		await roleMappingRuleRepository.save(
			roleMappingRuleRepository.create({
				expression: "{{ $claims.department === 'it' }}",
				role: adminRole,
				type: 'instance',
				order: 0,
			}),
		);

		vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
			mapped: {
				email: 'saml-expr-instance@example.com',
				firstName: 'SAML',
				lastName: 'User',
				userPrincipalName: 'saml-expr-instance',
			},
			raw: { department: 'it', email: 'saml-expr-instance@example.com' },
		});

		const mockRequest = {} as express.Request;
		const result = await samlService.handleSamlLogin(mockRequest, 'post');
		expect(result).toBeDefined();

		const personFromDB = await personRepository.findByEmailWithAuthIdentities(
			'saml-expr-instance@example.com',
		);
		expect(personFromDB!.role.slug).toEqual('global:admin');
	});

	it('should deny the login and create no account when no rule matches and the default condition is block access', async () => {
		const adminRole = await roleRepository.findOneOrFail({ where: { slug: 'global:admin' } });
		await roleMappingRuleRepository.save(
			roleMappingRuleRepository.create({
				expression: "{{ $claims.department === 'it' }}",
				role: adminRole,
				type: 'instance',
				order: 0,
			}),
		);
		const provisioningService = Container.get(ProvisioningService);
		// @ts-expect-error - provisioningConfig is private
		provisioningService.provisioningConfig.defaultInstanceRole = BLOCK_ACCESS_ASSIGNMENT;

		vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
			mapped: {
				email: 'saml-blocked-fallback@example.com',
				firstName: 'SAML',
				lastName: 'User',
				userPrincipalName: 'saml-blocked-fallback',
			},
			raw: { email: 'saml-blocked-fallback@example.com', department: 'sales' },
		});

		await expect(samlService.handleSamlLogin({} as express.Request, 'post')).rejects.toThrow(
			ForbiddenError,
		);

		const personFromDB = await personRepository.findByEmail('saml-blocked-fallback@example.com');
		expect(personFromDB).toBeNull();
	});

	it('should deny an existing user without touching their account when the default condition is block access', async () => {
		const adminRole = await roleRepository.findOneOrFail({ where: { slug: 'global:admin' } });
		await roleMappingRuleRepository.save(
			roleMappingRuleRepository.create({
				expression: "{{ $claims.department === 'it' }}",
				role: adminRole,
				type: 'instance',
				order: 0,
			}),
		);
		const provisioningService = Container.get(ProvisioningService);
		// @ts-expect-error - provisioningConfig is private
		provisioningService.provisioningConfig.defaultInstanceRole = BLOCK_ACCESS_ASSIGNMENT;

		const existingUser = await createUser({ password: randomValidPassword() });

		vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
			mapped: {
				email: existingUser.email,
				firstName: existingUser.firstName,
				lastName: existingUser.lastName,
				userPrincipalName: existingUser.email,
			},
			raw: { email: existingUser.email, department: 'sales' },
		});

		await expect(samlService.handleSamlLogin({} as express.Request, 'post')).rejects.toThrow(
			ForbiddenError,
		);

		// The account is kept as-is: not deactivated, role unchanged
		const reloaded = (await personRepository.findByIdWithRole(existingUser.id))!;
		expect(reloaded.role.slug).toBe('global:member');
		expect(reloaded.disabled).toBe(false);
	});

	it('should log in with the mapped role when a rule matches even though the default condition is block access', async () => {
		const adminRole = await roleRepository.findOneOrFail({ where: { slug: 'global:admin' } });
		await roleMappingRuleRepository.save(
			roleMappingRuleRepository.create({
				expression: "{{ $claims.department === 'it' }}",
				role: adminRole,
				type: 'instance',
				order: 0,
			}),
		);
		const provisioningService = Container.get(ProvisioningService);
		// @ts-expect-error - provisioningConfig is private
		provisioningService.provisioningConfig.defaultInstanceRole = BLOCK_ACCESS_ASSIGNMENT;

		vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
			mapped: {
				email: 'saml-mapped-role@example.com',
				firstName: 'SAML',
				lastName: 'User',
				userPrincipalName: 'saml-mapped-role',
			},
			raw: { email: 'saml-mapped-role@example.com', department: 'it' },
		});

		const result = await samlService.handleSamlLogin({} as express.Request, 'post');
		expect(result.authenticatedUser).toBeDefined();

		const personFromDB = (await personRepository.findByEmailWithAuthIdentities(
			'saml-mapped-role@example.com',
		))!;
		expect(personFromDB.role.slug).toBe('global:admin');
	});

	it('should redirect a blocked login to the sign-in page instead of answering with an error', async () => {
		const provisioningService = Container.get(ProvisioningService);
		// @ts-expect-error - provisioningConfig is private
		provisioningService.provisioningConfig.defaultInstanceRole = BLOCK_ACCESS_ASSIGNMENT;

		vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
			mapped: {
				email: 'saml-blocked-over-http@example.com',
				firstName: 'SAML',
				lastName: 'User',
				userPrincipalName: 'saml-blocked-over-http',
			},
			raw: { email: 'saml-blocked-over-http@example.com', department: 'sales' },
		});

		const response = await authOwnerAgent.post('/sso/saml/acs').expect(302);

		expect(response.headers.location).toContain('/signin?ssoError=access-denied');
	});

	it('should provision project role via expression mapping', async () => {
		const project = await createTeamProject('saml-expr-project-role-test');

		const editorRole = await roleRepository.findOneOrFail({ where: { slug: 'project:editor' } });
		const rule = roleMappingRuleRepository.create({
			expression: "{{ $claims.groups !== undefined && $claims.groups.includes('n8n-editors') }}",
			role: editorRole,
			type: 'project',
			order: 0,
		});
		rule.projects = [project];
		await roleMappingRuleRepository.save(rule);

		vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
			mapped: {
				email: 'saml-expr-project@example.com',
				firstName: 'SAML',
				lastName: 'User',
				userPrincipalName: 'saml-expr-project',
			},
			raw: {
				email: 'saml-expr-project@example.com',
				groups: ['n8n-editors', 'devops'],
			},
		});

		const mockRequest = {} as express.Request;
		const result = await samlService.handleSamlLogin(mockRequest, 'post');
		expect(result.authenticatedUser).toBeDefined();

		const projectRole = await getProjectRoleForUser(project.id, result.authenticatedUser!.id);
		expect(projectRole).toEqual('project:editor');
	});
});

describe('SAML account linking', () => {
	let samlService: SamlService;
	type PrivatePrefs = { _samlPreferences: SamlPreferences };

	const setEmailVerifiedRequired = (value: boolean) => {
		(samlService as unknown as PrivatePrefs)._samlPreferences.emailVerifiedRequired = value;
	};

	const loginWith = async (
		attributes: Partial<SamlUserAttributes> &
			Pick<SamlUserAttributes, 'email' | 'userPrincipalName'>,
	) => {
		vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
			mapped: { firstName: 'Saml', lastName: 'User', ...attributes },
			raw: {},
		});
		return await samlService.handleSamlLogin({} as express.Request, 'post');
	};

	const samlIdentitiesOf = async (user: User) =>
		await Container.get(AuthIdentityRepository).findBy({ userId: user.id, providerType: 'saml' });

	beforeAll(() => {
		samlService = Container.get(SamlService);
	});

	afterEach(() => {
		setEmailVerifiedRequired(false);
		vi.restoreAllMocks();
	});

	test('logs in the user that owns the SAML identity when the response carries the email of another user', async () => {
		const identityOwner = await createUser();
		const otherUser = await createUser();
		const upn = `upn-${identityOwner.id}`;
		await attachSamlIdentity(identityOwner, upn);

		const result = await loginWith({ email: otherUser.email, userPrincipalName: upn });

		expect(result.authenticatedUser?.id).toBe(identityOwner.id);
		expect(await samlIdentitiesOf(otherUser)).toHaveLength(0);
	});

	test('links a SAML identity to an existing user by email when the response carries no verification attribute', async () => {
		const user = await createUser();
		const upn = `upn-${user.id}`;

		const result = await loginWith({ email: user.email, userPrincipalName: upn });

		expect(result.authenticatedUser?.id).toBe(user.id);
		expect(await samlIdentitiesOf(user)).toEqual([expect.objectContaining({ providerId: upn })]);
	});

	// Admins can invite under SAML while SCIM is on. The invitee then signs in through SAML.
	test('links a SAML identity to an invited user by email and completes the invite', async () => {
		const invitee = await createUserShell(GLOBAL_MEMBER_ROLE);
		const upn = `upn-${invitee.id}`;

		const result = await loginWith({ email: invitee.email, userPrincipalName: upn });

		expect(result.authenticatedUser?.id).toBe(invitee.id);
		expect(await samlIdentitiesOf(invitee)).toEqual([expect.objectContaining({ providerId: upn })]);
		const userRepository = Container.get(UserRepository);
		expect(
			await userRepository.findOneOrFail({
				where: { id: invitee.id },
				relations: ['authIdentities', 'role'],
			}),
		).toMatchObject({ isPending: false, role: { slug: GLOBAL_MEMBER_ROLE.slug } });
		expect(await Container.get(PersonRepository).findManyByEmail([invitee.email])).toHaveLength(1);
	});

	test('does not link an existing user by email when the identity provider marks the email as not verified', async () => {
		const user = await createUser({ firstName: 'Local', lastName: 'Account' });

		await expect(
			loginWith({ email: user.email, userPrincipalName: `upn-${user.id}`, emailVerified: 'false' }),
		).rejects.toThrow(SamlEmailNotVerifiedError);

		expect(await samlIdentitiesOf(user)).toHaveLength(0);
		const stored = (await Container.get(PersonRepository).findById(user.id))!;
		expect(stored.firstName).toBe('Local');
		expect(stored.lastName).toBe('Account');
	});

	test('does not link an existing user by email when verification is required and the attribute is absent', async () => {
		setEmailVerifiedRequired(true);
		const user = await createUser();

		await expect(
			loginWith({ email: user.email, userPrincipalName: `upn-${user.id}` }),
		).rejects.toThrow(SamlEmailNotVerifiedError);

		expect(await samlIdentitiesOf(user)).toHaveLength(0);
	});

	test('links an existing user by email when verification is required and the identity provider verified the email', async () => {
		setEmailVerifiedRequired(true);
		const user = await createUser();
		const upn = `upn-${user.id}`;

		const result = await loginWith({
			email: user.email,
			userPrincipalName: upn,
			emailVerified: 'true',
		});

		expect(result.authenticatedUser?.id).toBe(user.id);
		expect(await samlIdentitiesOf(user)).toEqual([expect.objectContaining({ providerId: upn })]);
	});
});
