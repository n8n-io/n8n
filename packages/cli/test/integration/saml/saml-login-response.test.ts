// Global mocks in test/setup-mocks.ts replace `node:fs` with vi auto-mocks, which breaks the
// express view lookup of the connection test. The real fs lets the ACS handler render it.
vi.unmock('node:fs');

import type { SamlPreferences } from '@n8n/api-types';
import { createTeamProject, getProjectRoleForUser } from '@n8n/backend-test-utils';
import { PersonRepository, SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { randomBytes } from 'crypto';
import { jsonParse } from 'n8n-workflow';
import type { IdentityProviderInstance } from 'samlify';

import { AUTH_COOKIE_NAME, TEMPLATES_DIR } from '@/constants';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import {
	RSA_MISMATCHED_CERTIFICATE,
	RSA_TEST_CERTIFICATE,
	RSA_TEST_PRIVATE_KEY,
} from '@/modules/sso-saml/__tests__/saml-signing-test-fixtures';
import { SAML_PREFERENCES_DB_KEY, SAML_TRUSTED_SOURCE_NAME } from '@/modules/sso-saml/constants';
import { setSamlLoginEnabled } from '@/modules/sso-saml/saml-helpers';
import { SamlService } from '@/modules/sso-saml/saml.service.ee';
import { fromSamlSettings } from '@/modules/sso-saml/saml-trusted-source';
import {
	getServiceProviderEntityId,
	getServiceProviderReturnUrl,
} from '@/modules/sso-saml/service-provider.ee';

import { createHandlebarsEngine } from '@/utils/handlebars.util';

import { createMember, createOwner } from '../shared/db/users';
import * as utils from '../shared/utils/';

const IDP_ENTITY_ID = 'https://idp.example.com/metadata';
const OTHER_IDP_ENTITY_ID = 'https://other-idp.example.com/metadata';
const OTHER_SP_ENTITY_ID = 'https://other-sp.example.com/metadata';
const OTHER_SP_ACS_URL = 'https://other-sp.example.com/acs';
const POST_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';
const REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';

type LoginResponseFields = {
	audience: string;
	destination: string;
	recipient: string;
	email: string;
	projectRole?: string;
	/** Set only on the outer Response element, not in the assertion */
	outerInResponseTo?: string;
};

type Signing = { assertion: boolean; response: boolean };

const testServer = utils.setupTestServer({
	endpointGroups: ['saml'],
	enabledFeatures: ['feat:saml'],
	// As in production: the SAML settings save also writes the trusted source.
	modules: ['inbound-auth-core'],
});

// eslint-disable-next-line @typescript-eslint/consistent-type-imports
let samlify: typeof import('samlify');
let idp: IdentityProviderInstance;
/** A second identity provider: the signing key of the first, and an entity ID of its own. */
let otherIdp: IdentityProviderInstance;

const randomId = () => `_${randomBytes(16).toString('hex')}`;
const randomSamlEmail = () => `saml-${randomBytes(6).toString('hex')}@example.com`;

function attribute(name: string, value: string) {
	return [
		`<saml:Attribute Name="${name}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:uri">`,
		`<saml:AttributeValue xsi:type="xs:string">${value}</saml:AttributeValue>`,
		'</saml:Attribute>',
	].join('');
}

function buildLoginResponseXml(id: string, fields: LoginResponseFields, issuer: string) {
	const assertionId = randomId();
	const now = new Date();
	const issueInstant = now.toISOString();
	const notOnOrAfter = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
	const claims = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims';

	return [
		'<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"',
		` ID="${id}" Version="2.0" IssueInstant="${issueInstant}" Destination="${fields.destination}"`,
		fields.outerInResponseTo ? ` InResponseTo="${fields.outerInResponseTo}">` : '>',
		`<saml:Issuer>${issuer}</saml:Issuer>`,
		'<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>',
		'<saml:Assertion xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xs="http://www.w3.org/2001/XMLSchema"',
		` ID="${assertionId}" Version="2.0" IssueInstant="${issueInstant}">`,
		`<saml:Issuer>${issuer}</saml:Issuer>`,
		'<saml:Subject>',
		`<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${fields.email}</saml:NameID>`,
		'<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">',
		`<saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${fields.recipient}"/>`,
		'</saml:SubjectConfirmation>',
		'</saml:Subject>',
		`<saml:Conditions NotBefore="${issueInstant}" NotOnOrAfter="${notOnOrAfter}">`,
		`<saml:AudienceRestriction><saml:Audience>${fields.audience}</saml:Audience></saml:AudienceRestriction>`,
		'</saml:Conditions>',
		`<saml:AuthnStatement AuthnInstant="${issueInstant}" SessionIndex="${assertionId}">`,
		'<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>',
		'</saml:AuthnStatement>',
		'<saml:AttributeStatement>',
		attribute(`${claims}/emailaddress`, fields.email),
		attribute(`${claims}/firstname`, 'Saml'),
		attribute(`${claims}/lastname`, 'User'),
		attribute(`${claims}/upn`, fields.email),
		fields.projectRole ? attribute('n8n_projects', fields.projectRole) : '',
		'</saml:AttributeStatement>',
		'</saml:Assertion>',
		'</samlp:Response>',
	].join('');
}

/** Returns a base64 login response for this instance, signed by `provider`. */
async function createLoginResponse(
	overrides: Partial<LoginResponseFields> = {},
	signing: Signing = { assertion: true, response: false },
	provider: IdentityProviderInstance = idp,
): Promise<string> {
	const fields: LoginResponseFields = {
		audience: getServiceProviderEntityId(),
		destination: getServiceProviderReturnUrl(),
		recipient: getServiceProviderReturnUrl(),
		email: randomSamlEmail(),
		...overrides,
	};
	// The identity provider reads only the signing flags from this entity
	const signingTarget = samlify.ServiceProvider({
		entityID: fields.audience,
		wantAssertionsSigned: signing.assertion,
		wantMessageSigned: signing.response,
		assertionConsumerService: [{ Binding: POST_BINDING, Location: fields.destination }],
	});
	const id = randomId();
	// No login request: the response is unsolicited, as from the identity provider dashboard
	const issuer = provider.entityMeta.getEntityID();
	const { context } = await provider.createLoginResponse(
		signingTarget,
		{ extract: {} },
		'post',
		{ email: fields.email },
		() => ({ id, context: buildLoginResponseXml(id, fields, issuer) }),
	);
	return context;
}

async function postLoginResponse(samlResponse: string) {
	return await testServer.authlessAgent
		.post('/sso/saml/acs')
		.type('form')
		.send({ SAMLResponse: samlResponse });
}

function hasAuthCookie(response: { headers: Record<string, unknown> }) {
	const cookies = response.headers['set-cookie'];
	return (
		Array.isArray(cookies) && cookies.some((c: string) => c.startsWith(`${AUTH_COOKIE_NAME}=`))
	);
}

async function setIdentityProviderMetadata(metadata: string) {
	await Container.get(SamlService).setSamlPreferences({ metadata });
}

/**
 * Writes the SAML login of the trusted source as another instance does: this instance gets no
 * reload of its SAML settings. The store clears the cache, which the instances share.
 */
async function writeTrustedSourceLogin(
	overrides: Partial<SamlPreferences> = {},
	provider: IdentityProviderInstance = idp,
) {
	const settings = {
		...Container.get(SamlService).samlPreferences,
		metadata: provider.getMetadata(),
		...overrides,
	};
	await Container.get(TrustedSourceDbStore).saveSsoLogin({
		protocol: 'saml',
		name: SAML_TRUSTED_SOURCE_NAME,
		issuer: provider.entityMeta.getEntityID(),
		config: fromSamlSettings(settings),
	});
}

async function removeTrustedSourceLogin() {
	await Container.get(TrustedSourceDbStore).removeSsoLogin('saml');
}

beforeAll(async () => {
	samlify = await import('samlify');
	idp = samlify.IdentityProvider({
		entityID: IDP_ENTITY_ID,
		privateKey: RSA_TEST_PRIVATE_KEY,
		signingCert: RSA_TEST_CERTIFICATE,
		singleSignOnService: [{ Binding: REDIRECT_BINDING, Location: 'https://idp.example.com/sso' }],
	});
	otherIdp = samlify.IdentityProvider({
		entityID: OTHER_IDP_ENTITY_ID,
		privateKey: RSA_TEST_PRIVATE_KEY,
		signingCert: RSA_TEST_CERTIFICATE,
		singleSignOnService: [
			{ Binding: REDIRECT_BINDING, Location: 'https://other-idp.example.com/sso' },
		],
	});

	await Container.get(ProvisioningService).init();
	await setIdentityProviderMetadata(idp.getMetadata());
	await setSamlLoginEnabled(true);
});

describe('POST /sso/saml/acs with a signed login response', () => {
	test('accepts a response for this instance', async () => {
		const email = randomSamlEmail();

		const response = await postLoginResponse(await createLoginResponse({ email }));

		expect(response.status).toBe(302);
		expect(hasAuthCookie(response)).toBe(true);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.not.toBeNull();
	});

	// IAM-2134: The IdP omits the attribute when it removes the last project role.
	test('removes the last project membership when the next login omits n8n_projects', async ({
		onTestFinished,
	}) => {
		const provisioning = Container.get(ProvisioningService);
		const config = await provisioning.getConfig();
		config.scopesProvisionProjectRoles = true;
		onTestFinished(async () => await provisioning.init());

		const { id, email } = await createMember();
		const project = await createTeamProject();
		await postLoginResponse(
			await createLoginResponse({ email, projectRole: `${project.id}:editor` }),
		);
		expect(await getProjectRoleForUser(project.id, id)).toBe('project:editor');

		const response = await postLoginResponse(await createLoginResponse({ email }));

		expect(hasAuthCookie(response)).toBe(true);
		expect(await getProjectRoleForUser(project.id, id)).toBeUndefined();
	});

	test('rejects a response for another service provider', async () => {
		const email = randomSamlEmail();
		const samlResponse = await createLoginResponse({
			email,
			audience: OTHER_SP_ENTITY_ID,
			destination: OTHER_SP_ACS_URL,
			recipient: OTHER_SP_ACS_URL,
		});

		const response = await postLoginResponse(samlResponse);

		expect(response.status).toBe(401);
		expect(hasAuthCookie(response)).toBe(false);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.toBeNull();
	});

	test('rejects a response for a different audience', async () => {
		const response = await postLoginResponse(
			await createLoginResponse({ audience: OTHER_SP_ENTITY_ID }),
		);

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('ERR_AUDIENCE_MISMATCH');
	});

	test('rejects a response with a different Destination', async () => {
		const response = await postLoginResponse(
			await createLoginResponse({ destination: OTHER_SP_ACS_URL }),
		);

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('ERR_RECIPIENT_MISMATCH');
	});

	test('rejects a response with a different Recipient', async () => {
		const response = await postLoginResponse(
			await createLoginResponse({ recipient: OTHER_SP_ACS_URL }),
		);

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('ERR_RECIPIENT_MISMATCH');
	});

	test('accepts each response only once', async () => {
		const samlResponse = await createLoginResponse();

		const first = await postLoginResponse(samlResponse);
		const second = await postLoginResponse(samlResponse);

		expect(first.status).toBe(302);
		expect(second.status).toBe(401);
		expect(second.body.message).toContain('ERR_REPLAYED_ASSERTION');
		expect(hasAuthCookie(second)).toBe(false);
	});

	test.each([
		{ name: 'only the assertion is signed', signing: { assertion: true, response: false } },
		{ name: 'only the response is signed', signing: { assertion: false, response: true } },
		{ name: 'both are signed', signing: { assertion: true, response: true } },
	])('accepts a response where $name', async ({ signing }) => {
		const response = await postLoginResponse(await createLoginResponse({}, signing));

		expect(response.status).toBe(302);
	});

	test('rejects an InResponseTo value that only the unsigned response element carries', async () => {
		const response = await postLoginResponse(
			await createLoginResponse({ outerInResponseTo: randomId() }),
		);

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('ERR_INRESPONSETO_MISMATCH');
	});
});

describe('POST /sso/saml/acs with different identity provider metadata', () => {
	afterEach(async () => await setIdentityProviderMetadata(idp.getMetadata()));

	test('accepts a signing certificate without a use attribute', async () => {
		await setIdentityProviderMetadata(idp.getMetadata().replace(' use="signing"', ''));

		const response = await postLoginResponse(await createLoginResponse());

		expect(response.status).toBe(302);
	});

	test('rejects a response when the metadata has no signing certificate', async () => {
		await setIdentityProviderMetadata(
			idp.getMetadata().replace(' use="signing"', ' use="encryption"'),
		);

		const response = await postLoginResponse(await createLoginResponse());

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('NO_SELECTED_CERTIFICATE');
	});
});

describe('POST /sso/saml/acs when the trusted source decides the login', () => {
	const fromOtherProvider = async (email: string) =>
		await createLoginResponse({ email }, undefined, otherIdp);

	/** The metadata of the first provider, with a signing certificate that is not its own. */
	const metadataWithAnotherCertificate = () =>
		samlify
			.IdentityProvider({
				entityID: IDP_ENTITY_ID,
				signingCert: RSA_MISMATCHED_CERTIFICATE,
				singleSignOnService: [
					{ Binding: REDIRECT_BINDING, Location: 'https://idp.example.com/sso' },
				],
			})
			.getMetadata();

	beforeEach(async () => {
		vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');
		await writeTrustedSourceLogin();
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await setSamlLoginEnabled(true);
	});

	test('signs the user in when the response is from the provider of the source', async () => {
		const email = randomSamlEmail();

		const response = await postLoginResponse(await createLoginResponse({ email }));

		expect(response.status).toBe(302);
		expect(hasAuthCookie(response)).toBe(true);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.not.toBeNull();
	});

	test('signs the user in with the source that a save of the SAML settings wrote', async () => {
		await removeTrustedSourceLogin();
		// The save that an admin makes in the SAML settings.
		await Container.get(SamlService).setSamlPreferences({ loginEnabled: true });
		const email = randomSamlEmail();

		const response = await postLoginResponse(await createLoginResponse({ email }));

		expect(response.status).toBe(302);
		expect(hasAuthCookie(response)).toBe(true);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.not.toBeNull();
	});

	test('rejects a response from another provider', async () => {
		const email = randomSamlEmail();

		const response = await postLoginResponse(await fromOtherProvider(email));

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('ERR_UNMATCH_ISSUER');
		expect(hasAuthCookie(response)).toBe(false);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.toBeNull();
	});

	test('rejects a response that the provider of the source did not sign', async () => {
		// The settings of this instance still have the certificate that signs the response.
		await writeTrustedSourceLogin({ metadata: metadataWithAnotherCertificate() });
		const email = randomSamlEmail();

		const response = await postLoginResponse(await createLoginResponse({ email }));

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('ERROR_UNMATCH_CERTIFICATE_DECLARATION_IN_METADATA');
		expect(hasAuthCookie(response)).toBe(false);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.toBeNull();
	});

	test('checks the response against the provider of the source, not of the settings', async () => {
		// The settings of this instance still name the first provider.
		await writeTrustedSourceLogin({}, otherIdp);
		const email = randomSamlEmail();

		const fromSourceProvider = await postLoginResponse(await fromOtherProvider(email));
		const fromSettingsProvider = await postLoginResponse(await createLoginResponse());

		expect(fromSourceProvider.status).toBe(302);
		expect(hasAuthCookie(fromSourceProvider)).toBe(true);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.not.toBeNull();
		expect(fromSettingsProvider.status).toBe(401);
		expect(fromSettingsProvider.body.message).toContain('ERR_UNMATCH_ISSUER');
		expect(hasAuthCookie(fromSettingsProvider)).toBe(false);
	});

	test('reads the attributes with the mapping of the source', async () => {
		const claims = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims';
		await writeTrustedSourceLogin({
			mapping: {
				email: `${claims}/emailaddress`,
				// The settings of this instance read the first name from the `firstname` claim.
				firstName: `${claims}/lastname`,
				lastName: `${claims}/firstname`,
				userPrincipalName: `${claims}/upn`,
			},
		});
		const email = randomSamlEmail();

		const response = await postLoginResponse(await createLoginResponse({ email }));

		expect(response.status).toBe(302);
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.toMatchObject({
			firstName: 'User',
			lastName: 'Saml',
		});
	});

	test('applies the email rule of the source when the login links a user by email', async () => {
		// The settings of this instance do not require a verified email.
		await writeTrustedSourceLogin({ emailVerifiedRequired: true });
		const member = await createMember();

		const response = await postLoginResponse(await createLoginResponse({ email: member.email }));

		expect(response.status).toBe(401);
		expect(response.body.message).toContain('Email address is not verified');
		expect(hasAuthCookie(response)).toBe(false);
	});

	test.each([
		{
			name: 'the SAML login of the source is off',
			arrange: async () => await writeTrustedSourceLogin({ loginEnabled: false }),
		},
		{
			name: 'no source holds the SAML login',
			arrange: async () => await removeTrustedSourceLogin(),
		},
		{
			name: 'SAML login is off on this instance',
			arrange: async () => await setSamlLoginEnabled(false),
		},
	])('refuses the response with 401 when $name', async ({ arrange }) => {
		await arrange();
		const email = randomSamlEmail();

		const response = await postLoginResponse(await createLoginResponse({ email }));

		expect(response.status).toBe(401);
		expect(response.body.message).toBe('SAML Authentication failed: SAML login is not enabled');
		expect(hasAuthCookie(response)).toBe(false);
		// Refused before the response is read: the login creates no user.
		await expect(Container.get(PersonRepository).findByEmail(email)).resolves.toBeNull();
	});

	test('refuses the next response after another instance turned the login off', async () => {
		// The sources are in the cache of this instance, with the login on.
		await Container.get(TrustedSourceDbStore).listAll();
		await writeTrustedSourceLogin({ loginEnabled: false });

		const response = await postLoginResponse(await createLoginResponse());

		expect(response.status).toBe(401);
		expect(hasAuthCookie(response)).toBe(false);
	});

	test('does not read the source when the flag is off', async () => {
		vi.unstubAllEnvs();
		await removeTrustedSourceLogin();

		const response = await postLoginResponse(await createLoginResponse());

		expect(response.status).toBe(302);
		expect(hasAuthCookie(response)).toBe(true);
	});

	describe('after a start that could not store the SAML settings as a trusted source', () => {
		let savedRow: string | undefined;

		/**
		 * Starts this instance again, as after an upgrade, with settings that no trusted source can
		 * hold. The metadata URL is not a URL, so the start reads the stored metadata, as before,
		 * and the start-up step fails.
		 */
		const restartWithSettingsNoSourceCanHold = async () => {
			const settingsRepository = Container.get(SettingsRepository);
			const row = await settingsRepository.findByKey(SAML_PREFERENCES_DB_KEY);
			if (!row) throw new Error('No SAML settings are saved');
			savedRow = row.value;
			const settings = jsonParse<SamlPreferences>(row.value);
			await settingsRepository.update(
				{ key: SAML_PREFERENCES_DB_KEY },
				{ value: JSON.stringify({ ...settings, metadataUrl: 'idp.example.com/metadata' }) },
			);
			await Container.get(SamlService).init();
		};

		afterEach(async () => {
			if (savedRow === undefined) return;
			// A start with the saved settings brings the source in line again.
			await Container.get(SettingsRepository).update(
				{ key: SAML_PREFERENCES_DB_KEY },
				{ value: savedRow },
			);
			savedRow = undefined;
			await Container.get(SamlService).init();
		});

		test.each([
			{ name: 'no source holds the SAML login', arrange: removeTrustedSourceLogin },
			{
				name: 'the source of another provider holds the SAML login',
				arrange: async () => await writeTrustedSourceLogin({}, otherIdp),
			},
		])('signs the user in with the SAML settings when $name', async ({ arrange }) => {
			await arrange();
			await restartWithSettingsNoSourceCanHold();
			const email = randomSamlEmail();

			const response = await postLoginResponse(await createLoginResponse({ email }));

			expect(response.status).toBe(302);
			expect(hasAuthCookie(response)).toBe(true);
			await expect(Container.get(PersonRepository).findByEmail(email)).resolves.not.toBeNull();
		});

		test('rejects a response from the provider of a source that the start left out of date', async () => {
			await writeTrustedSourceLogin({}, otherIdp);
			await restartWithSettingsNoSourceCanHold();
			const email = randomSamlEmail();

			const response = await postLoginResponse(await fromOtherProvider(email));

			expect(response.status).toBe(401);
			expect(response.body.message).toContain('ERR_UNMATCH_ISSUER');
			expect(hasAuthCookie(response)).toBe(false);
			await expect(Container.get(PersonRepository).findByEmail(email)).resolves.toBeNull();
		});

		test('refuses the response with 401 when SAML login is off on this instance', async () => {
			await restartWithSettingsNoSourceCanHold();
			await setSamlLoginEnabled(false);

			const response = await postLoginResponse(await createLoginResponse());

			expect(response.status).toBe(401);
			expect(response.body.message).toBe('SAML Authentication failed: SAML login is not enabled');
			expect(hasAuthCookie(response)).toBe(false);
		});
	});
});

describe('POST /sso/saml/acs with a response that fails a check', () => {
	/** The message of a refused response, as on master before the check moved. */
	const REFUSED =
		'SAML Authentication failed: SAML Authentication failed. Could not parse SAML response.';

	/** A signed response with an attribute value that changed after the signature. */
	const changedAfterSignature = async () => {
		const xml = Buffer.from(await createLoginResponse(), 'base64').toString('utf8');
		const changed = xml.replace('>Saml</saml:AttributeValue>', '>Changed</saml:AttributeValue>');
		if (changed === xml) throw new Error('The response has no first name to change');
		return Buffer.from(changed, 'utf8').toString('base64');
	};
	const notXml = async () => Buffer.from('not a SAML response', 'utf8').toString('base64');
	const notSamlSchema = async () =>
		Buffer.from(
			'<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_a" Version="2.0"><samlp:Unknown/></samlp:Response>',
			'utf8',
		).toString('base64');

	describe.each([
		{ loginReads: 'the SAML settings', flag: 'false' },
		{ loginReads: 'the trusted source', flag: 'true' },
	])('when the login reads $loginReads', ({ flag }) => {
		beforeEach(async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', flag);
			await writeTrustedSourceLogin();
		});

		afterEach(() => vi.unstubAllEnvs());

		test.each([
			{
				name: 'a signature that does not match the document',
				samlResponse: changedAfterSignature,
				message: `${REFUSED} FAILED_TO_VERIFY_SIGNATURE`,
			},
			{
				name: 'an issuer that is not the identity provider',
				samlResponse: async () => await createLoginResponse({}, undefined, otherIdp),
				message: `${REFUSED} ERR_UNMATCH_ISSUER`,
			},
			{
				name: 'a document that is not XML',
				samlResponse: notXml,
				message: `${REFUSED} ERR_INVALID_XML`,
			},
			{
				name: 'a document that the SAML schema does not allow',
				samlResponse: notSamlSchema,
				message: `${REFUSED} Invalid SAML metadata`,
			},
		])('refuses $name with the same message as before', async ({ samlResponse, message }) => {
			const response = await postLoginResponse(await samlResponse());

			expect(response.status).toBe(401);
			expect(response.body.message).toBe(message);
			expect(hasAuthCookie(response)).toBe(false);
		});
	});
});

describe('POST /sso/saml/acs for a connection test with settings that are not saved', () => {
	beforeAll(() => {
		// The ACS handler renders the result of a connection test with handlebars.
		testServer.app.engine('handlebars', createHandlebarsEngine());
		testServer.app.set('view engine', 'handlebars');
		testServer.app.set('views', TEMPLATES_DIR);
	});

	/** Starts a connection test with the metadata of `provider`, as the SSO page does before a save. */
	const startConnectionTest = async (provider: IdentityProviderInstance) => {
		const ownerAgent = testServer.authAgentFor(await createOwner());
		const response = await ownerAgent
			.post('/sso/saml/config/test')
			.send({ metadata: provider.getMetadata(), loginBinding: 'redirect' })
			.expect(200);
		const relayState = new URL(response.body.data as string).searchParams.get('RelayState');
		if (!relayState) throw new Error('The connection test gave no RelayState');
		return relayState;
	};

	const postTestResponse = async (relayState: string, samlResponse: string) =>
		await testServer.authlessAgent
			.post('/sso/saml/acs')
			.type('form')
			.send({ RelayState: relayState, SAMLResponse: samlResponse });

	test('shows the attributes of a response from the provider under test', async () => {
		// The saved settings name the first provider.
		const relayState = await startConnectionTest(otherIdp);

		const response = await postTestResponse(
			relayState,
			await createLoginResponse({}, undefined, otherIdp),
		);

		expect(response.status).toBe(200);
		expect(response.text).toContain('SAML Connection Test was successful');
		expect(hasAuthCookie(response)).toBe(false);
	});

	test('shows the refusal of a response from the provider of the saved settings', async () => {
		const relayState = await startConnectionTest(otherIdp);

		const response = await postTestResponse(relayState, await createLoginResponse());

		expect(response.status).toBe(200);
		expect(response.text).toContain('SAML Connection Test failed');
		expect(response.text).toContain('ERR_UNMATCH_ISSUER');
		expect(hasAuthCookie(response)).toBe(false);
	});
});
