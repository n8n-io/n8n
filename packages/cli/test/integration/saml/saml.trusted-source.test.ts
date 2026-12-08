import { CacheService } from '@n8n/backend-services';
import { SettingsRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomBytes } from 'crypto';
import type { IdentityProviderInstance } from 'samlify';

import { AUTH_COOKIE_NAME } from '@/constants';
import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import {
	RSA_TEST_CERTIFICATE,
	RSA_TEST_PRIVATE_KEY,
} from '@/modules/sso-saml/__tests__/saml-signing-test-fixtures';
import { SAML_PREFERENCES_DB_KEY } from '@/modules/sso-saml/constants';
import { setSamlLoginEnabled } from '@/modules/sso-saml/saml-helpers';
import { SamlService } from '@/modules/sso-saml/saml.service.ee';
import {
	getServiceProviderEntityId,
	getServiceProviderReturnUrl,
} from '@/modules/sso-saml/service-provider.ee';

import * as utils from '../shared/utils/';

const IDP_ENTITY_ID = 'https://idp.example.com/saml-metadata';
const POST_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';
const REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const CLAIMS = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims';

const testServer = utils.setupTestServer({
	endpointGroups: ['saml'],
	modules: ['inbound-auth-core'],
	enabledFeatures: ['feat:saml'],
});

// eslint-disable-next-line @typescript-eslint/consistent-type-imports
let samlify: typeof import('samlify');
let idp: IdentityProviderInstance;
let samlService: SamlService;
let store: TrustedSourceDbStore;

const randomId = () => `_${randomBytes(16).toString('hex')}`;

const attribute = (name: string, value: string) =>
	`<saml:Attribute Name="${name}"><saml:AttributeValue xsi:type="xs:string">${value}</saml:AttributeValue></saml:Attribute>`;

async function createLoginResponse(email: string): Promise<string> {
	const audience = getServiceProviderEntityId();
	const acs = getServiceProviderReturnUrl();
	const target = samlify.ServiceProvider({
		entityID: audience,
		wantAssertionsSigned: true,
		assertionConsumerService: [{ Binding: POST_BINDING, Location: acs }],
	});
	const id = randomId();
	const assertionId = randomId();
	const now = new Date().toISOString();
	const later = new Date(Date.now() + 5 * 60 * 1000).toISOString();
	const xml = [
		'<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"',
		` ID="${id}" Version="2.0" IssueInstant="${now}" Destination="${acs}">`,
		`<saml:Issuer>${IDP_ENTITY_ID}</saml:Issuer>`,
		'<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>',
		'<saml:Assertion xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xs="http://www.w3.org/2001/XMLSchema"',
		` ID="${assertionId}" Version="2.0" IssueInstant="${now}">`,
		`<saml:Issuer>${IDP_ENTITY_ID}</saml:Issuer>`,
		'<saml:Subject>',
		`<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID>`,
		'<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">',
		`<saml:SubjectConfirmationData NotOnOrAfter="${later}" Recipient="${acs}"/>`,
		'</saml:SubjectConfirmation>',
		'</saml:Subject>',
		`<saml:Conditions NotBefore="${now}" NotOnOrAfter="${later}">`,
		`<saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction>`,
		'</saml:Conditions>',
		`<saml:AuthnStatement AuthnInstant="${now}" SessionIndex="${assertionId}">`,
		'<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>',
		'</saml:AuthnStatement>',
		'<saml:AttributeStatement>',
		attribute(`${CLAIMS}/emailaddress`, email),
		attribute(`${CLAIMS}/firstname`, 'Saml'),
		attribute(`${CLAIMS}/lastname`, 'User'),
		attribute(`${CLAIMS}/upn`, email),
		'</saml:AttributeStatement>',
		'</saml:Assertion>',
		'</samlp:Response>',
	].join('');
	const { context } = await idp.createLoginResponse(
		target,
		{ extract: {} },
		'post',
		{ email },
		() => ({ id, context: xml }),
	);
	return context;
}

const postLoginResponse = async (samlResponse: string) =>
	await testServer.authlessAgent
		.post('/sso/saml/acs')
		.type('form')
		.send({ SAMLResponse: samlResponse });

const hasAuthCookie = (response: { headers: Record<string, unknown> }) => {
	const cookies = response.headers['set-cookie'];
	return (
		Array.isArray(cookies) && cookies.some((c: string) => c.startsWith(`${AUTH_COOKIE_NAME}=`))
	);
};

const samlSources = async () =>
	(await store.listAll()).filter((source) => source.config.login?.saml !== undefined);

const randomEmail = () => `saml-${randomBytes(6).toString('hex')}@example.com`;

beforeAll(async () => {
	samlify = await import('samlify');
	idp = samlify.IdentityProvider({
		entityID: IDP_ENTITY_ID,
		privateKey: RSA_TEST_PRIVATE_KEY,
		signingCert: RSA_TEST_CERTIFICATE,
		singleSignOnService: [{ Binding: REDIRECT_BINDING, Location: 'https://idp.example.com/sso' }],
	});
	samlService = Container.get(SamlService);
	store = Container.get(TrustedSourceDbStore);
	await Container.get(ProvisioningService).init();
});

beforeEach(async () => {
	process.env.N8N_ENV_FEAT_SSO_TRUSTED_SOURCE = 'true';
	await Container.get(DataSource).getRepository(TrustedSourceEntity).clear();
	await Container.get(CacheService).reset();
	await samlService.setSamlPreferences({ metadata: idp.getMetadata() });
	await setSamlLoginEnabled(true);
	await samlService.setSamlPreferences({ loginEnabled: true });
});

afterEach(() => {
	delete process.env.N8N_ENV_FEAT_SSO_TRUSTED_SOURCE;
});

describe('SAML settings as a trusted source', () => {
	test('the save writes one SAML source under the IdP entity ID', async () => {
		const [source, ...others] = await samlSources();

		expect(others).toEqual([]);
		expect(source).toMatchObject({
			name: 'SSO (SAML)',
			issuer: IDP_ENTITY_ID,
			type: 'saml',
			managedBy: 'admin',
		});
		expect(source.config.surfaces).toEqual({ 'sso-login': {} });
		expect(source.config.login?.saml?.enabled).toBe(true);
	});

	test('the login verifies the response through the source', async () => {
		const email = randomEmail();

		const response = await postLoginResponse(await createLoginResponse(email));

		expect(response.status).toBe(302);
		expect(hasAuthCookie(response)).toBe(true);
	});

	test('the login is refused when no source holds the SAML login', async () => {
		await Container.get(DataSource).getRepository(TrustedSourceEntity).clear();
		await Container.get(CacheService).reset();

		const response = await postLoginResponse(await createLoginResponse(randomEmail()));

		expect(response.status).toBe(401);
		expect(hasAuthCookie(response)).toBe(false);
	});

	test('the startup copy restores the source from the settings row, once', async () => {
		await Container.get(DataSource).getRepository(TrustedSourceEntity).clear();
		await Container.get(CacheService).reset();

		await samlService.copySettingsToTrustedSource();
		await samlService.copySettingsToTrustedSource();

		const sources = await samlSources();
		expect(sources).toHaveLength(1);
		expect(sources[0].issuer).toBe(IDP_ENTITY_ID);
		expect(
			await Container.get(SettingsRepository).findByKey(SAML_PREFERENCES_DB_KEY),
		).not.toBeNull();
	});

	test('a SAML save does not strip the OIDC login of another source', async () => {
		const oidcIssuer = 'https://oidc.example.com';
		const write = await Container.get(TransactionRunner).run(
			{},
			async (ctx) =>
				await store.saveSsoLogin(
					{
						name: 'SSO (OIDC)',
						issuer: oidcIssuer,
						config: {
							version: 3,
							authentication: { type: 'oauth2' },
							surfaces: { 'sso-login': {} },
							login: {
								enabled: false,
								oidc: {
									discoveryEndpoint: `${oidcIssuer}/.well-known/openid-configuration`,
									clientId: 'c',
									clientSecret: 's',
								},
							},
						},
					},
					ctx,
				),
		);
		await store.invalidateAfterSsoWrite(write);

		await samlService.setSamlPreferences({ loginLabel: 'Corp SAML' });

		const oidc = await store.getByIssuer(oidcIssuer);
		expect(oidc?.config.login?.oidc?.clientId).toBe('c');
		const [saml] = await samlSources();
		expect(saml.config.login?.saml?.loginLabel).toBe('Corp SAML');
	});

	test('the login is refused when the source has the login turned off', async () => {
		await samlService.setSamlPreferences({ loginEnabled: false });
		await setSamlLoginEnabled(true);

		const response = await postLoginResponse(await createLoginResponse(randomEmail()));

		expect(response.status).toBe(401);
		expect(hasAuthCookie(response)).toBe(false);
	});
});
