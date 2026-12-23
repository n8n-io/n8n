import { createTeamProject, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { Project } from '@n8n/db';
import {
	ProjectSecretsProviderAccessRepository,
	SecretsProviderConnectionRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { Cipher } from 'n8n-core';
import type { ICredentialTestFunction, ICredentialType, INodeProperties } from 'n8n-workflow';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { ExternalSecretsManager } from '@/modules/external-secrets.ee/external-secrets-manager.ee';
import { ExternalSecretsProviders } from '@/modules/external-secrets.ee/external-secrets-providers.ee';
import { ExternalSecretsConfig } from '@/modules/external-secrets.ee/external-secrets.config';

import { DummyProvider, MockProviders } from '../../shared/external-secrets/utils';
import { saveCredential } from '../shared/db/credentials';
import { createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import { setupTestServer } from '../shared/utils';

const CREDENTIAL_TYPE = 'secretScopingTest';

class SecretScopingTestCredential implements ICredentialType {
	name = CREDENTIAL_TYPE;

	displayName = 'Secret Scoping Test';

	properties: INodeProperties[] = [
		{ displayName: 'Token', name: 'token', type: 'string', default: '' },
	];

	test: ICredentialTestFunction = async () => ({ status: 'OK', message: 'Connection successful!' });
}

const mockProvidersInstance = new MockProviders();
mockProvidersInstance.setProviders({ dummy: DummyProvider });
mockInstance(ExternalSecretsProviders, mockProvidersInstance);
mockInstance(ExternalSecretsConfig, { externalSecretsForProjects: true });

describe('POST /credentials/test with external secret references', () => {
	const testServer = setupTestServer({
		endpointGroups: ['credentials', 'externalSecrets'],
		enabledFeatures: ['feat:externalSecrets', 'feat:sharing'],
		modules: ['external-secrets'],
		quotas: { 'quota:maxTeamProjects': -1 },
	});

	let ownerAgent: SuperAgentTest;
	let projectWithAccess: Project;
	let projectWithoutAccess: Project;

	async function createDummyConnection(projectIds: string[]): Promise<void> {
		const connectionRepository = Container.get(SecretsProviderConnectionRepository);
		const projectAccessRepository = Container.get(ProjectSecretsProviderAccessRepository);
		const cipher = Container.get(Cipher);

		const connection = await connectionRepository.save(
			connectionRepository.create({
				providerKey: 'dummy',
				type: 'dummy',
				encryptedSettings: cipher.encryptWithInstanceKey({ username: 'u' }),
				isEnabled: true,
			}),
		);

		if (projectIds.length > 0) {
			await projectAccessRepository.save(
				projectIds.map((projectId) =>
					projectAccessRepository.create({
						secretsProviderConnectionId: connection.id,
						projectId,
					}),
				),
			);
		}
	}

	async function testWithTransientSecretReference(credentialId: string, credentialName: string) {
		return await ownerAgent.post('/credentials/test').send({
			credentials: {
				id: credentialId,
				name: credentialName,
				type: CREDENTIAL_TYPE,
				data: { token: '={{ $secrets.dummy.test1 }}' },
			},
		});
	}

	beforeAll(async () => {
		const owner = await createOwner();
		ownerAgent = testServer.authAgentFor(owner);
		Container.get(LoadNodesAndCredentials).loaded.credentials = {
			[CREDENTIAL_TYPE]: { type: new SecretScopingTestCredential(), sourcePath: '' },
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

	test('does not resolve a provider the credential project cannot access', async () => {
		const credential = await saveCredential(
			{ name: 'No access credential', type: CREDENTIAL_TYPE, data: { token: 'innocuous' } },
			{ project: projectWithoutAccess, role: 'credential:owner' },
		);

		const response = await testWithTransientSecretReference(credential.id, credential.name);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.status).toBe('Error');
		expect(response.body.data.message).toContain('Could not load secrets');
	});

	test('resolves a provider the credential project can access', async () => {
		const credential = await saveCredential(
			{ name: 'With access credential', type: CREDENTIAL_TYPE, data: { token: 'innocuous' } },
			{ project: projectWithAccess, role: 'credential:owner' },
		);

		const response = await testWithTransientSecretReference(credential.id, credential.name);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.status).toBe('OK');
	});
});
