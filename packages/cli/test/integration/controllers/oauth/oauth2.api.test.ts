// Global mocks in test/setup-mocks.ts replace `node:fs` with vi auto-mocks,
// which breaks express view lookup when rendering the OAuth2 callback templates.
vi.unmock('node:fs');

import { Logger } from '@n8n/backend-common';
import { SsrfProtectionService } from '@n8n/backend-network';
import { CacheService } from '@n8n/backend-services';
import { createTeamProject, linkUserToProject, testDb } from '@n8n/backend-test-utils';
import { ERROR_RESPONSES } from '@n8n/client-oauth2';
import { GlobalConfig, InstanceSettingsConfig, SsrfProtectionConfig } from '@n8n/config';
import type { CredentialsEntity, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { response as Response } from 'express';
import { parseHTML } from 'linkedom';
import { Cipher } from 'n8n-core';
import nock from 'nock';
import { parse as parseQs } from 'querystring';

import { TEMPLATES_DIR } from '@/constants';
import { CredentialsHelper } from '@/credentials-helper';
import { ExternalHooks } from '@/external-hooks';
import { OauthService, type OauthFlowState } from '@/oauth/oauth.service';
import { MAX_CSRF_AGE } from '@/oauth/types';
import { createHandlebarsEngine } from '@/utils/handlebars.util';
import {
	decryptCredentialData,
	getCredentialById,
	saveCredential,
	shareCredentialWithUsers,
} from '@test-integration/db/credentials';
import { createMember, createOwner } from '@test-integration/db/users';
import type { SuperAgentTest } from '@test-integration/types';
import { setupTestServer } from '@test-integration/utils';

describe('OAuth2 API', () => {
	const testServer = setupTestServer({ endpointGroups: ['oauth2'] });

	let owner: User;
	let anotherUser: User;
	let ownerAgent: SuperAgentTest;
	let credential: CredentialsEntity;
	const credentialData = {
		clientId: 'client_id',
		clientSecret: 'client_secret',
		authUrl: 'https://test.domain/oauth2/auth',
		accessTokenUrl: 'https://test.domain/oauth2/token',
		authQueryParameters: 'access_type=offline',
	};

	CredentialsHelper.prototype.applyDefaultsAndOverwrites = async (_, decryptedDataOriginal) =>
		decryptedDataOriginal;

	beforeAll(async () => {
		owner = await createOwner();
		anotherUser = await createMember();
		ownerAgent = testServer.authAgentFor(owner);
	});

	beforeEach(async () => {
		await testDb.truncate(['SharedCredentials', 'CredentialsEntity']);
		credential = await saveCredential(
			{
				name: 'Test',
				type: 'testOAuth2Api',
				data: credentialData,
			},
			{
				user: owner,
				role: 'credential:owner',
			},
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('should return a valid auth URL when the auth flow is initiated', async () => {
		const response = await ownerAgent
			.get('/oauth2-credential/auth')
			.query({ id: credential.id })
			.expect(200);
		const authUrl = new URL(response.body.data);
		expect(authUrl.hostname).toBe('test.domain');
		expect(authUrl.pathname).toBe('/oauth2/auth');

		const queryParams = parseQs(authUrl.search.slice(1));
		expect(queryParams).toMatchObject({
			access_type: 'offline',
			client_id: 'client_id',
			redirect_uri: 'http://localhost:5678/rest/oauth2-credential/callback',
			response_type: 'code',
			scope: 'openid',
		});

		// Verify state is base64-encoded and contains expected structure. The CSRF
		// payload now lives server-side in the per-flow cache, so the URL state carries
		// only the signed token and timestamp.
		expect(queryParams.state).toBeDefined();
		const decodedState = JSON.parse(Buffer.from(queryParams.state as string, 'base64').toString());
		expect(decodedState).toMatchObject({
			token: expect.any(String),
			createdAt: expect.any(Number),
		});
		expect(decodedState.data).toBeUndefined();
	});

	it('should allow external hook to modify oAuthOptions and state', async () => {
		const externalHooks = Container.get(ExternalHooks);

		// Mock the external hook to modify both redirectUri and state
		const hookSpy = vi.fn(async function (oAuthOptions) {
			// Modify redirectUri directly in oAuthOptions
			oAuthOptions.redirectUri = 'https://custom.domain/callback';

			// Decode base64 state, add host property, and re-encode
			const stateJson = JSON.parse(Buffer.from(oAuthOptions.state, 'base64').toString());
			stateJson.host = 'custom.host.com';
			oAuthOptions.state = Buffer.from(JSON.stringify(stateJson)).toString('base64');
		});

		externalHooks['registered']['oauth2.authenticate'] = [hookSpy];

		const response = await ownerAgent
			.get('/oauth2-credential/auth')
			.query({ id: credential.id })
			.expect(200);

		const authUrl = new URL(response.body.data);
		const queryParams = parseQs(authUrl.search.slice(1));

		// Verify the hook was called
		expect(hookSpy).toHaveBeenCalledTimes(1);

		// Verify redirectUri was modified
		expect(queryParams.redirect_uri).toBe('https://custom.domain/callback');

		// Verify the state is base64-encoded
		expect(queryParams.state).toBeDefined();
		expect(typeof queryParams.state).toBe('string');

		// Decode and verify the state contains the host property (plaintext in base64)
		const decodedState = JSON.parse(Buffer.from(queryParams.state as string, 'base64').toString());
		expect(decodedState.host).toBe('custom.host.com');
		expect(decodedState.token).toBeDefined();
		expect(decodedState.createdAt).toBeDefined();
		// The CSRF payload is no longer carried in the URL.
		expect(decodedState.data).toBeUndefined();

		// The original CSRF data is preserved server-side in the per-flow cache.
		const flowState = await Container.get(CacheService).get<OauthFlowState>(
			`oauth:flow:${decodedState.token}`,
		);
		expect(flowState?.stateData?.cid).toBe(credential.id);
		expect(flowState?.stateData?.userId).toBe(owner.id);
	});

	it('should fail on auth when callback is called as another user', async () => {
		const oauthService = Container.get(OauthService);
		const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
		const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
			this.end();
			return this;
		});

		await ownerAgent.get('/oauth2-credential/auth').query({ id: credential.id }).expect(200);

		const [_, state] = await csrfSpy.mock.results[0].value;

		await testServer
			.authAgentFor(anotherUser)
			.get('/oauth2-credential/callback')
			.query({ code: 'auth_code', state })
			.expect(200);

		expect(renderSpy).toHaveBeenCalledWith('oauth-error-callback', {
			error: { message: 'Unauthorized' },
		});
	});

	describe('callback route accessibility', () => {
		// The callback route must be reachable without
		// an n8n session (so external/dynamic-credential OAuth flows complete) while the handler
		// still enforces session-bound validation for static credentials.
		it('should reach the handler when called without authentication', async () => {
			const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
				this.end();
				return this;
			});

			await testServer.authlessAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state: 'invalid_state' })
				.expect(200);

			expect(renderSpy).toHaveBeenCalledWith(
				'oauth-error-callback',
				expect.objectContaining({
					error: expect.objectContaining({ message: expect.any(String) }),
				}),
			);
		});

		it('should reject an unauthenticated callback for a static credential', async () => {
			const oauthService = Container.get(OauthService);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
			const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
				this.end();
				return this;
			});

			await ownerAgent.get('/oauth2-credential/auth').query({ id: credential.id }).expect(200);

			const [, state] = await csrfSpy.mock.results[0].value;

			await testServer.authlessAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(renderSpy).toHaveBeenCalledWith('oauth-error-callback', {
				error: { message: 'Unauthorized' },
			});
		});
	});

	it('should handle a valid callback without auth', async () => {
		const oauthService = Container.get(OauthService);
		const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
		const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
			this.end();
			return this;
		});

		await ownerAgent.get('/oauth2-credential/auth').query({ id: credential.id }).expect(200);

		const [_, state] = await csrfSpy.mock.results[0].value;

		nock('https://test.domain').post('/oauth2/token').reply(200, { access_token: 'updated_token' });

		await ownerAgent
			.get('/oauth2-credential/callback')
			.query({ code: 'auth_code', state })
			.expect(200);

		expect(renderSpy).toHaveBeenCalledWith('oauth-callback');

		const updatedCredential = await Container.get(CredentialsHelper).getCredentials(
			credential,
			credential.type,
		);
		expect(await updatedCredential.getData()).toEqual({
			...credentialData,
			oauthTokenData: { access_token: 'updated_token' },
		});
		// CSRF/PKCE state must never be persisted on the credential.
		expect(await updatedCredential.getData()).not.toHaveProperty('csrfSecret');
		expect(await updatedCredential.getData()).not.toHaveProperty('codeVerifier');
	});

	describe('per-flow state isolation', () => {
		const renderCallback = () =>
			vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
				this.end();
				return this;
			});

		// IAM-719: when two users on the same shared credential start OAuth concurrently,
		// neither flow may clobber the other's CSRF/PKCE state.
		// We use a project-scoped credential with two editors — both have credential:update,
		// which is the realistic setup where multiple users connect their own account to
		// the same shared blueprint.
		it('lets two users complete concurrent OAuth flows on the same credential', async () => {
			const teamProject = await createTeamProject(undefined, owner);
			const editorA = await createMember();
			const editorB = await createMember();
			await linkUserToProject(editorA, teamProject, 'project:editor');
			await linkUserToProject(editorB, teamProject, 'project:editor');
			const projectCredential = await saveCredential(
				{ name: 'Project OAuth2', type: 'testOAuth2Api', data: credentialData },
				{ project: teamProject, role: 'credential:owner' },
			);
			const editorAAgent = testServer.authAgentFor(editorA);
			const editorBAgent = testServer.authAgentFor(editorB);

			const oauthService = Container.get(OauthService);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
			renderCallback();

			// Both users initiate /auth back-to-back. Under the old behavior the second
			// init would overwrite the first user's csrfSecret on the shared credential
			// and the first user's callback would fail.
			await editorAAgent
				.get('/oauth2-credential/auth')
				.query({ id: projectCredential.id })
				.expect(200);
			await editorBAgent
				.get('/oauth2-credential/auth')
				.query({ id: projectCredential.id })
				.expect(200);

			const [, stateA] = await csrfSpy.mock.results[0].value;
			const [, stateB] = await csrfSpy.mock.results[1].value;
			expect(stateA).not.toBe(stateB);

			nock('https://test.domain').post('/oauth2/token').reply(200, { access_token: 'token_A' });
			nock('https://test.domain').post('/oauth2/token').reply(200, { access_token: 'token_B' });

			// Editor A completes first; editor B's flow must still succeed afterwards.
			await editorAAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'code_A', state: stateA })
				.expect(200);

			await editorBAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'code_B', state: stateB })
				.expect(200);
		});

		it('rejects a replayed callback (state token already consumed)', async () => {
			const oauthService = Container.get(OauthService);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
			const renderSpy = renderCallback();

			await ownerAgent.get('/oauth2-credential/auth').query({ id: credential.id }).expect(200);
			const [, state] = await csrfSpy.mock.results[0].value;

			nock('https://test.domain').post('/oauth2/token').reply(200, { access_token: 'first_token' });

			// First callback consumes the state.
			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);
			expect(renderSpy).toHaveBeenLastCalledWith('oauth-callback');

			// Replay with the same state must be rejected.
			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);
			expect(renderSpy).toHaveBeenLastCalledWith(
				'oauth-error-callback',
				expect.objectContaining({
					error: expect.objectContaining({ message: 'The OAuth callback state is invalid!' }),
				}),
			);
		});

		describe('callback state without a matching cache entry', () => {
			const instanceKeyData = () =>
				Container.get(Cipher).encryptWithInstanceKey(
					JSON.stringify({
						cid: credential.id,
						origin: 'static-credential',
						userId: owner.id,
					}),
				);
			const changeLastByte = (value: string) => {
				const bytes = Buffer.from(value, 'base64');
				bytes[bytes.length - 1] ^= 0x01;
				return bytes.toString('base64');
			};

			it.each([
				['no extra data', () => ({})],
				['data encrypted with the instance key', () => ({ data: instanceKeyData() })],
				['changed encrypted data', () => ({ data: changeLastByte(instanceKeyData()) })],
				['data that is not encrypted', () => ({ data: 'not-encrypted' })],
			])('rejects the state with the same error when it carries %s', async (_, extraFields) => {
				const renderSpy = renderCallback();
				const decryptSpy = vi.spyOn(Container.get(Cipher), 'decryptV2');

				// Same shape as createCsrfState produces, but never stored in the cache.
				const fakeState = { token: 'forged-token', createdAt: Date.now(), ...extraFields() };
				const encodedState = Buffer.from(JSON.stringify(fakeState)).toString('base64');

				await testServer.authlessAgent
					.get('/oauth2-credential/callback')
					.query({ code: 'auth_code', state: encodedState })
					.expect(200);

				expect(decryptSpy).not.toHaveBeenCalled();
				expect(renderSpy).toHaveBeenLastCalledWith('oauth-error-callback', {
					error: { message: 'The OAuth callback state is invalid!' },
				});
			});

			it.each([
				['an object', { state: { token: 'forged-token' } }],
				['a list', { state: ['forged-token', 'forged-token'] }],
			])('rejects the state with the same error when it is %s', async (_, stateQuery) => {
				const renderSpy = renderCallback();

				await testServer.authlessAgent
					.get('/oauth2-credential/callback')
					.query({ code: 'auth_code', ...stateQuery })
					.expect(200);

				expect(renderSpy).toHaveBeenLastCalledWith('oauth-error-callback', {
					error: { message: 'The OAuth callback state is invalid!' },
				});
			});
		});
	});

	describe('OAuth reconnect authorization', () => {
		const sharedCredentialPayload = {
			name: 'Shared OAuth2 credential',
			type: 'testOAuth2Api',
			data: credentialData,
		};

		const expectNoCsrfStateOnCredential = async (credentialId: string) => {
			const stored = await getCredentialById(credentialId);
			expect(stored).not.toBeNull();
			const decrypted = (await decryptCredentialData(stored!)) as Record<string, unknown>;
			expect(decrypted).not.toHaveProperty('csrfSecret');
			expect(decrypted).not.toHaveProperty('codeVerifier');
		};

		it('should reject auth start for a sharee with credential:user role', async () => {
			const sharee = await createMember();
			await shareCredentialWithUsers(credential, [sharee]);

			const response = await testServer
				.authAgentFor(sharee)
				.get('/oauth2-credential/auth')
				.query({ id: credential.id });

			expect(response.statusCode).toBe(404);
			await expectNoCsrfStateOnCredential(credential.id);
		});

		it('should reject auth start for a project viewer on a project-shared credential', async () => {
			const projectViewer = await createMember();
			const teamProject = await createTeamProject(undefined, owner);
			await linkUserToProject(projectViewer, teamProject, 'project:viewer');

			const projectCredential = await saveCredential(sharedCredentialPayload, {
				project: teamProject,
				role: 'credential:owner',
			});

			const response = await testServer
				.authAgentFor(projectViewer)
				.get('/oauth2-credential/auth')
				.query({ id: projectCredential.id });

			expect(response.statusCode).toBe(404);
			await expectNoCsrfStateOnCredential(projectCredential.id);
		});

		it('should allow auth start for a project editor on a project-shared credential', async () => {
			const projectEditor = await createMember();
			const teamProject = await createTeamProject(undefined, owner);
			await linkUserToProject(projectEditor, teamProject, 'project:editor');

			const projectCredential = await saveCredential(sharedCredentialPayload, {
				project: teamProject,
				role: 'credential:owner',
			});

			const response = await testServer
				.authAgentFor(projectEditor)
				.get('/oauth2-credential/auth')
				.query({ id: projectCredential.id });

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toContain('https://test.domain/oauth2/auth');
		});

		it('should reject callback when requester lacks credential:update on the target credential', async () => {
			const sharee = await createMember();
			await shareCredentialWithUsers(credential, [sharee]);

			const oauthService = Container.get(OauthService);
			const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
				this.end();
				return this;
			});

			// Make the flow's stored userId equal the requesting member, so the userId
			// equality check inside decodeCsrfState passes and the credential scope check
			// is the only remaining gate. The CSRF payload lives server-side in the
			// per-flow cache now, so we rewrite the cached stateData (rather than the URL).
			const ownerAgentForSetup = testServer.authAgentFor(owner);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
			await ownerAgentForSetup
				.get('/oauth2-credential/auth')
				.query({ id: credential.id })
				.expect(200);
			const [, ownerState] = await csrfSpy.mock.results[0].value;

			const decoded = JSON.parse(Buffer.from(ownerState, 'base64').toString());
			const cacheService = Container.get(CacheService);
			const cacheKey = `oauth:flow:${decoded.token}`;
			const flowState = await cacheService.get<OauthFlowState>(cacheKey);
			flowState!.stateData!.userId = sharee.id;
			await cacheService.set(cacheKey, flowState, MAX_CSRF_AGE);
			const reencodedState = ownerState;

			nock('https://test.domain')
				.post('/oauth2/token')
				.reply(200, { access_token: 'member_token' });

			await testServer
				.authAgentFor(sharee)
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state: reencodedState })
				.expect(200);

			expect(renderSpy).toHaveBeenCalledWith('oauth-error-callback', {
				error: { message: 'Credential not found' },
			});

			const updatedCredential = await Container.get(CredentialsHelper).getCredentials(
				credential,
				credential.type,
			);
			const credentials = await updatedCredential.getData();
			expect(credentials.oauthTokenData).toBeUndefined();
		});
	});

	describe('access token exchange network restrictions', () => {
		let ssrfProtectionConfig: SsrfProtectionConfig;
		let originalEnabled: boolean;

		beforeAll(() => {
			ssrfProtectionConfig = Container.get(SsrfProtectionConfig);
			originalEnabled = ssrfProtectionConfig.enabled;
		});

		beforeEach(() => {
			nock.cleanAll();
			ssrfProtectionConfig.enabled = true;
		});

		afterAll(() => {
			ssrfProtectionConfig.enabled = originalEnabled;
		});

		it('should apply the same network access restrictions as other outbound OAuth requests', async () => {
			const restrictedAccessTokenUrl = 'http://169.254.169.254/latest/meta-data/token';
			const restrictedCredential = await saveCredential(
				{
					name: 'Restricted target',
					type: 'testOAuth2Api',
					data: { ...credentialData, accessTokenUrl: restrictedAccessTokenUrl },
				},
				{ user: owner, role: 'credential:owner' },
			);

			const oauthService = Container.get(OauthService);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
			const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
				this.end();
				return this;
			});

			await ownerAgent
				.get('/oauth2-credential/auth')
				.query({ id: restrictedCredential.id })
				.expect(200);
			const [, state] = await csrfSpy.mock.results[0].value;

			const validateUrlSpy = vi.spyOn(Container.get(SsrfProtectionService), 'validateUrl');

			const tokenScope = nock('http://169.254.169.254')
				.post('/latest/meta-data/token')
				.reply(400, { error: 'invalid_client', error_description: 'internal-response-marker' });

			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(validateUrlSpy).toHaveBeenCalledWith(
				expect.objectContaining({ href: restrictedAccessTokenUrl }),
			);
			expect(tokenScope.isDone()).toBe(false);
			expect(renderSpy).not.toHaveBeenCalledWith(
				'oauth-error-callback',
				expect.objectContaining({
					error: expect.objectContaining({
						reason: expect.stringContaining('internal-response-marker'),
					}),
				}),
			);
		});

		it('should complete the exchange against any reachable endpoint when restrictions are off', async () => {
			// An instance that leaves the guard off must keep working against endpoints the
			// enabled configuration would reject, e.g. a self-hosted OAuth server on the LAN.
			ssrfProtectionConfig.enabled = false;

			const localAccessTokenUrl = 'http://10.20.30.40/oauth2/token';
			const localCredential = await saveCredential(
				{
					name: 'Self-hosted target',
					type: 'testOAuth2Api',
					data: { ...credentialData, accessTokenUrl: localAccessTokenUrl },
				},
				{ user: owner, role: 'credential:owner' },
			);

			const oauthService = Container.get(OauthService);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
			const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
				this.end();
				return this;
			});

			await ownerAgent.get('/oauth2-credential/auth').query({ id: localCredential.id }).expect(200);
			const [, state] = await csrfSpy.mock.results[0].value;

			const validateUrlSpy = vi.spyOn(Container.get(SsrfProtectionService), 'validateUrl');

			const tokenScope = nock('http://10.20.30.40')
				.post('/oauth2/token')
				.reply(200, { access_token: 'self_hosted_token' });

			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(tokenScope.isDone()).toBe(true);
			expect(validateUrlSpy).not.toHaveBeenCalled();
			expect(renderSpy).toHaveBeenCalledWith('oauth-callback');

			const stored = await getCredentialById(localCredential.id);
			const decrypted = (await decryptCredentialData(stored!)) as Record<string, unknown>;
			expect(decrypted.oauthTokenData).toEqual(
				expect.objectContaining({ access_token: 'self_hosted_token' }),
			);
		});
	});

	describe('callback error detail', () => {
		beforeAll(() => {
			testServer.app.engine('handlebars', createHandlebarsEngine());
			testServer.app.set('view engine', 'handlebars');
			testServer.app.set('views', TEMPLATES_DIR);
		});

		// Earlier tests leave unconsumed token-endpoint interceptors behind, which would
		// otherwise answer these requests with a success response.
		beforeEach(() => {
			nock.cleanAll();
		});

		const startFlowAndSpyOnRender = async (credentialId = credential.id) => {
			const oauthService = Container.get(OauthService);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();
			const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (this: any) {
				this.end();
				return this;
			});

			await ownerAgent.get('/oauth2-credential/auth').query({ id: credentialId }).expect(200);
			const [, state] = await csrfSpy.mock.results[0].value;

			return { renderSpy, state };
		};

		it('should render the OAuth2 error code without the accompanying description', async () => {
			const { renderSpy, state } = await startFlowAndSpyOnRender();

			nock('https://test.domain')
				.post('/oauth2/token')
				.reply(400, { error: 'invalid_client', error_description: 'upstream-response-marker' });

			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(renderSpy).toHaveBeenCalledWith(
				'oauth-error-callback',
				expect.objectContaining({
					error: expect.objectContaining({ reason: 'invalid_client' }),
				}),
			);
			expect(JSON.stringify(renderSpy.mock.calls)).not.toContain('upstream-response-marker');
		});

		it('should not render the token endpoint response body when it is not an OAuth2 error', async () => {
			const { renderSpy, state } = await startFlowAndSpyOnRender();

			nock('https://test.domain')
				.post('/oauth2/token')
				.reply(400, { internalField: 'upstream-response-marker' });

			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(renderSpy).toHaveBeenCalledWith('oauth-error-callback', {
				error: { message: 'HTTP status 400', reason: undefined },
			});
		});

		// Regression test for IAM-1933: the serialized server log must preserve the provider's
		// OAuth2 error code and error_description while keeping error_description out of the page.
		it('should log the provider error code and error_description on token exchange failure without rendering error_description', async () => {
			const { renderSpy, state } = await startFlowAndSpyOnRender();
			const loggerErrorMock = vi.mocked(Container.get(Logger).error);
			loggerErrorMock.mockClear();

			nock('https://test.domain').post('/oauth2/token').reply(400, {
				error: 'invalid_client',
				error_description: 'The OAuth client was not found.',
			});

			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(renderSpy).toHaveBeenCalledWith(
				'oauth-error-callback',
				expect.objectContaining({
					error: expect.objectContaining({ reason: 'invalid_client' }),
				}),
			);
			expect(JSON.stringify(renderSpy.mock.calls)).not.toContain('The OAuth client was not found.');

			expect(loggerErrorMock).toHaveBeenCalled();

			// Run the captured error log through a real Logger so serializeError() executes
			// identically to production (which drops non-standard properties like AuthError.body).
			const realLogger = new Logger(
				Container.get(GlobalConfig),
				Container.get(InstanceSettingsConfig),
				{ isRoot: false },
			);
			const internalLogSpy = vi.spyOn(realLogger.getInternalLogger(), 'log');
			for (const [message, metadata] of loggerErrorMock.mock.calls) {
				realLogger.error(message, metadata ? { ...metadata } : {});
			}

			const serializedErrorLogs = JSON.stringify(internalLogSpy.mock.calls);
			expect(serializedErrorLogs).toContain('The OAuth client was not found.');
			expect(serializedErrorLogs).toContain('invalid_client');
		});

		it('should redact configured client credentials from logged error_description on token exchange failure', async () => {
			const { state } = await startFlowAndSpyOnRender();
			const loggerErrorMock = vi.mocked(Container.get(Logger).error);
			loggerErrorMock.mockClear();

			const basicToken = Buffer.from(
				`${credentialData.clientId}:${credentialData.clientSecret}`,
			).toString('base64');

			nock('https://test.domain')
				.post('/oauth2/token')
				.reply(400, {
					error: 'invalid_client',
					error_description: `Invalid secret ${credentialData.clientSecret} in Basic ${basicToken}`,
				});

			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(loggerErrorMock).toHaveBeenCalled();

			const realLogger = new Logger(
				Container.get(GlobalConfig),
				Container.get(InstanceSettingsConfig),
				{ isRoot: false },
			);
			const internalLogSpy = vi.spyOn(realLogger.getInternalLogger(), 'log');
			for (const [message, metadata] of loggerErrorMock.mock.calls) {
				realLogger.error(message, metadata ? { ...metadata } : {});
			}

			const serializedErrorLogs = JSON.stringify(internalLogSpy.mock.calls);
			expect(serializedErrorLogs).toContain('Invalid secret [REDACTED] in [REDACTED]');
			expect(serializedErrorLogs).not.toContain(credentialData.clientSecret);
			expect(serializedErrorLogs).not.toContain(basicToken);
		});

		// Regression test for IAM-1933: the error callback page script must pass the safe OAuth2
		// error code to the editor window instead of posting only a bare "error" string.
		it('should post the OAuth2 error code from the callback error page without leaking error_description', async () => {
			const oauthService = Container.get(OauthService);
			const csrfSpy = vi.spyOn(oauthService, 'createCsrfState').mockClear();

			await ownerAgent.get('/oauth2-credential/auth').query({ id: credential.id }).expect(200);
			const [, state] = await csrfSpy.mock.results[0].value;

			nock('https://test.domain').post('/oauth2/token').reply(400, {
				error: 'invalid_client',
				error_description: 'The OAuth client was not found.',
			});

			const response = await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(response.text).not.toContain('The OAuth client was not found.');

			const { window, document } = parseHTML(response.text);
			const scriptElement = document.querySelector('script');
			expect(scriptElement?.textContent).toBeTruthy();
			Object.defineProperty(document, 'currentScript', {
				value: scriptElement,
				configurable: true,
			});

			const broadcastMessages: Array<{ channel: string; data: unknown }> = [];
			const openerMessages: Array<{ data: unknown; targetOrigin: string }> = [];

			class MockBroadcastChannel {
				constructor(private readonly name: string) {}
				postMessage(data: unknown) {
					broadcastMessages.push({ channel: this.name, data });
				}
			}

			Object.defineProperty(window, 'opener', {
				value: {
					postMessage(data: unknown, targetOrigin: string) {
						openerMessages.push({ data, targetOrigin });
					},
				},
				configurable: true,
			});

			// eslint-disable-next-line @typescript-eslint/no-implied-eval
			new Function('window', 'document', 'BroadcastChannel', scriptElement!.textContent!)(
				window,
				document,
				MockBroadcastChannel,
			);

			expect(broadcastMessages).toHaveLength(1);
			expect(broadcastMessages[0].channel).toBe('oauth-callback');
			expect(JSON.stringify(broadcastMessages[0].data)).toContain('invalid_client');

			expect(openerMessages).toHaveLength(1);
			expect(JSON.stringify(openerMessages[0].data)).toContain('invalid_client');
		});

		// Some OAuth2 token endpoints (such as Zoho) return HTTP 200 with an `{ error }`
		// body. The callback must fail instead of saving that body as oauthTokenData
		// without an access token.
		it('should fail the callback and not store oauthTokenData when the token endpoint returns HTTP 200 with an OAuth2 error', async () => {
			const oauthCredential = await saveCredential(
				{
					name: 'Generic OAuth2 (Body Auth)',
					type: 'oAuth2Api',
					data: {
						...credentialData,
						grantType: 'authorizationCode',
						authentication: 'body',
						scope: 'ZohoCRM.modules.accounts.READ',
					},
				},
				{ user: owner, role: 'credential:owner' },
			);

			const { renderSpy, state } = await startFlowAndSpyOnRender(oauthCredential.id);

			const tokenScope = nock('https://test.domain')
				.post('/oauth2/token')
				.reply(200, { error: 'invalid_client' });

			await ownerAgent
				.get('/oauth2-credential/callback')
				.query({ code: 'auth_code', state })
				.expect(200);

			expect(tokenScope.isDone()).toBe(true);
			expect(renderSpy).toHaveBeenCalledWith('oauth-error-callback', {
				error: {
					message: ERROR_RESPONSES.invalid_client,
					reason: 'invalid_client',
					code: 'invalid_client',
				},
			});
			expect(renderSpy).not.toHaveBeenCalledWith('oauth-callback');

			const stored = await getCredentialById(oauthCredential.id);
			const decrypted = (await decryptCredentialData(stored!)) as Record<string, unknown>;
			expect(decrypted.oauthTokenData).toBeUndefined();
		});
	});
});
