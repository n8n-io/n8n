// Global mocks in test/setup-mocks.ts replace `node:fs` with vi auto-mocks,
// which breaks express view lookup when rendering the OAuth2 callback templates.
vi.unmock('node:fs');

import { createTeamProject, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { CredentialsEntity, Project } from '@n8n/db';
import {
	CredentialsEntity as CredentialsEntityClass,
	CredentialsRepository,
	ProjectSecretsProviderAccessRepository,
	SecretsProviderConnectionRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { response as Response } from 'express';
import { Cipher } from 'n8n-core';
import type { ICredentialType, INodeProperties } from 'n8n-workflow';
import nock from 'nock';
import { parse as parseQs } from 'querystring';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { ExternalSecretsManager } from '@/modules/external-secrets.ee/external-secrets-manager.ee';
import { ExternalSecretsProviders } from '@/modules/external-secrets.ee/external-secrets-providers.ee';
import { ExternalSecretsConfig } from '@/modules/external-secrets.ee/external-secrets.config';
import { OauthService } from '@/oauth/oauth.service';

import { DummyProvider, MockProviders } from '../../shared/external-secrets/utils';
import { encryptCredentialData, saveCredential } from '../shared/db/credentials';
import { createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import { setupTestServer } from '../shared/utils';

const CREDENTIAL_TYPE = 'secretScopingOAuth2Api';

class SecretScopingOAuth2Credential implements ICredentialType {
	name = CREDENTIAL_TYPE;

	displayName = 'Secret Scoping OAuth2';

	properties: INodeProperties[] = [
		{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' },
		{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', default: '' },
		{ displayName: 'Auth URL', name: 'authUrl', type: 'string', default: '' },
		{ displayName: 'Access Token URL', name: 'accessTokenUrl', type: 'string', default: '' },
		{ displayName: 'Authentication', name: 'authentication', type: 'hidden', default: 'body' },
	];
}

const mockProvidersInstance = new MockProviders();
mockProvidersInstance.setProviders({ dummy: DummyProvider });
mockInstance(ExternalSecretsProviders, mockProvidersInstance);
mockInstance(ExternalSecretsConfig, { externalSecretsForProjects: true });

describe('OAuth2 callback with external secret references', () => {
	const testServer = setupTestServer({
		endpointGroups: ['oauth2', 'externalSecrets'],
		enabledFeatures: ['feat:externalSecrets', 'feat:sharing'],
		modules: ['external-secrets'],
		quotas: { 'quota:maxTeamProjects': -1 },
	});

	const credentialData = {
		clientId: 'client_id',
		clientSecret: 'client_secret',
		authUrl: 'https://test.domain/oauth2/auth',
		accessTokenUrl: 'https://test.domain/oauth2/token',
		authentication: 'body',
	};

	let ownerAgent: SuperAgentTest;
	let projectWithAccess: Project;
	let projectWithoutAccess: Project;

	async function createDummyConnection(projectIds: string[]): Promise<void> {
		const connectionRepository = Container.get(SecretsProviderConnectionRepository);
		const projectAccessRepository = Container.get(ProjectSecretsProviderAccessRepository);

		const connection = await connectionRepository.save(
			connectionRepository.create({
				providerKey: 'dummy',
				type: 'dummy',
				encryptedSettings: Container.get(Cipher).encryptWithInstanceKey({ username: 'u' }),
				isEnabled: true,
			}),
		);

		await projectAccessRepository.save(
			projectIds.map((projectId) =>
				projectAccessRepository.create({ secretsProviderConnectionId: connection.id, projectId }),
			),
		);
	}

	async function storeCredentialData(credential: CredentialsEntity, data: object) {
		const entity = Object.assign(new CredentialsEntityClass(), {
			id: credential.id,
			name: credential.name,
			type: credential.type,
			data,
		});
		await encryptCredentialData(entity);
		await Container.get(CredentialsRepository).update(credential.id, { data: entity.data });
	}

	async function completeFlowWithSecretReferenceInClientSecret(project: Project) {
		const credential = await saveCredential(
			{ name: 'OAuth2', type: CREDENTIAL_TYPE, data: credentialData },
			{ project, role: 'credential:owner' },
		);
		const csrfSpy = vi.spyOn(Container.get(OauthService), 'createCsrfState');
		const renderSpy = vi.spyOn(Response, 'render').mockImplementation(function (
			this: typeof Response,
		) {
			this.end();
		});

		await ownerAgent.get('/oauth2-credential/auth').query({ id: credential.id }).expect(200);
		const [, state] = await csrfSpy.mock.results[0].value;

		await storeCredentialData(credential, {
			...credentialData,
			clientSecret: '={{ $secrets.dummy.test1 }}',
		});

		const tokenRequestBodies: Array<Record<string, unknown>> = [];
		nock('https://test.domain')
			.post('/oauth2/token', (body: string | Record<string, unknown>) => {
				tokenRequestBodies.push(typeof body === 'string' ? parseQs(body) : body);
				return true;
			})
			.reply(200, { access_token: 'token' });

		await ownerAgent
			.get('/oauth2-credential/callback')
			.query({ code: 'auth_code', state })
			.expect(200);

		return { renderSpy, tokenRequestBodies };
	}

	beforeAll(async () => {
		const owner = await createOwner();
		ownerAgent = testServer.authAgentFor(owner);
		Container.get(LoadNodesAndCredentials).loaded.credentials = {
			[CREDENTIAL_TYPE]: { type: new SecretScopingOAuth2Credential(), sourcePath: '' },
		};
	});

	beforeEach(async () => {
		await testDb.truncate([
			'SecretsProviderConnection',
			'ProjectSecretsProviderAccess',
			'CredentialsEntity',
			'SharedCredentials',
			'Project',
		]);

		projectWithAccess = await createTeamProject('With access');
		projectWithoutAccess = await createTeamProject('Without access');

		await createDummyConnection([projectWithAccess.id]);
		await Container.get(ExternalSecretsManager).reloadAllProviders();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		nock.cleanAll();
	});

	test('does not resolve a provider the credential project cannot access', async () => {
		const { renderSpy, tokenRequestBodies } =
			await completeFlowWithSecretReferenceInClientSecret(projectWithoutAccess);

		expect(renderSpy).toHaveBeenCalledWith('oauth-error-callback', {
			error: expect.objectContaining({ message: 'Could not load secrets' }),
		});
		expect(tokenRequestBodies).toEqual([]);
	});

	test('resolves a provider the credential project can access', async () => {
		const { renderSpy, tokenRequestBodies } =
			await completeFlowWithSecretReferenceInClientSecret(projectWithAccess);

		expect(renderSpy).toHaveBeenCalledWith('oauth-callback');
		expect(tokenRequestBodies).toEqual([expect.objectContaining({ client_secret: 'value1' })]);
	});
});
