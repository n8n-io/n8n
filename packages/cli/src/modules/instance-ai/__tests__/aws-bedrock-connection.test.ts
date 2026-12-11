import type * as AwsSignIn from '@n8n/n8n-nodes-langchain/aws';

vi.mock('@n8n/n8n-nodes-langchain/aws', async (importOriginal) => ({
	...(await importOriginal<typeof AwsSignIn>()),
	createRoleCredentialProvider: vi.fn(),
	hostCredentialProvider: vi.fn(),
}));

import { InstanceAiConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { createRoleCredentialProvider, hostCredentialProvider } from '@n8n/n8n-nodes-langchain/aws';
import { mock } from 'vitest-mock-extended';
import { Aws } from 'n8n-nodes-base/credentials/Aws.credentials';
import { AwsAssumeRole } from 'n8n-nodes-base/credentials/AwsAssumeRole.credentials';

import { CredentialTypes } from '@/credential-types';

import {
	AwsBedrockConnection,
	readAwsBedrockCredential,
	readAwsBedrockEnvironment,
} from '../aws-bedrock-connection';

const environment = { ...new InstanceAiConfig(), bedrockRegion: 'us-east-1' };

const keys = {
	bedrockAccessKeyId: 'AKIAENV',
	bedrockSecretAccessKey: 'env-secret',
};

const role = {
	bedrockRoleArn: 'arn:aws:iam::123456789012:role/bedrock',
	bedrockExternalId: 'external-id',
};

const expectedRole = {
	region: 'us-east-1',
	roleArn: 'arn:aws:iam::123456789012:role/bedrock',
	externalId: 'external-id',
	roleSessionName: 'n8n-session',
	bedrockRuntimeEndpoint: '',
};

describe('readAwsBedrockEnvironment', () => {
	it.each([
		[
			'access keys',
			{ ...keys, bedrockSessionToken: 'env-session' },
			{
				type: 'keys',
				credentials: {
					accessKeyId: 'AKIAENV',
					secretAccessKey: 'env-secret',
					sessionToken: 'env-session',
				},
			},
		],
		['the identity of the host', {}, { type: 'host' }],
		[
			'a role assumed with the access keys',
			{ ...keys, ...role },
			{
				type: 'role',
				role: {
					...expectedRole,
					stsCredentials: { accessKeyId: 'AKIAENV', secretAccessKey: 'env-secret' },
				},
			},
		],
		['a role assumed with the identity of the host', role, { type: 'role', role: expectedRole }],
	])('signs in with %s', (_name, variables, auth) => {
		expect(readAwsBedrockEnvironment({ ...environment, ...variables }, true)).toEqual({
			region: 'us-east-1',
			baseURL: 'https://bedrock-runtime.us-east-1.amazonaws.com',
			auth,
		});
	});

	it('uses the regional endpoint of the AWS partition without an endpoint override', () => {
		expect(
			readAwsBedrockEnvironment({ ...environment, ...keys, bedrockRegion: 'cn-north-1' }, false)
				.baseURL,
		).toBe('https://bedrock-runtime.cn-north-1.amazonaws.com.cn');
	});

	it('fills the region into the endpoint', () => {
		expect(
			readAwsBedrockEnvironment(
				{
					...environment,
					...keys,
					bedrockEndpoint: 'https://vpce-1.bedrock-runtime.{region}.vpce.amazonaws.com/',
				},
				false,
			),
		).toMatchObject({ baseURL: 'https://vpce-1.bedrock-runtime.us-east-1.vpce.amazonaws.com' });
	});
});

describe('readAwsBedrockCredential', () => {
	beforeEach(() => {
		Container.set(
			CredentialTypes,
			mock<CredentialTypes>({
				getProperties: (type) =>
					type === 'aws' ? new Aws().properties : new AwsAssumeRole().properties,
			}),
		);
	});

	it('fills the defaults that a saved credential leaves out', () => {
		expect(
			readAwsBedrockCredential('awsAssumeRole', {
				useSystemCredentialsForRole: true,
				roleArn: expectedRole.roleArn,
				externalId: expectedRole.externalId,
			}),
		).toMatchObject({
			region: 'us-east-1',
			auth: { type: 'role', role: { roleSessionName: 'n8n-session' } },
		});
	});

	it('ignores the endpoint of a credential with custom endpoints off', () => {
		const data = {
			region: 'eu-central-1',
			accessKeyId: 'AKIAKEY',
			secretAccessKey: 'secret',
			bedrockRuntimeEndpoint: 'https://old.example.com',
		};

		expect(readAwsBedrockCredential('aws', data).baseURL).toBe(
			'https://bedrock-runtime.eu-central-1.amazonaws.com',
		);
		expect(readAwsBedrockCredential('aws', { ...data, customEndpoints: true }).baseURL).toBe(
			'https://old.example.com',
		);
	});
});

describe('AwsBedrockConnection', () => {
	const roleSignIn = (variables = role) =>
		readAwsBedrockEnvironment({ ...environment, ...keys, ...variables }, false);
	const firstCredentials = { accessKeyId: 'ASIA1', secretAccessKey: 's1', sessionToken: 't1' };
	const secondCredentials = { accessKeyId: 'ASIA2', secretAccessKey: 's2', sessionToken: 't2' };

	const stsCall =
		vi.fn<
			() => Promise<{
				accessKeyId: string;
				secretAccessKey: string;
				sessionToken: string;
				expiration?: Date;
			}>
		>();

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
		vi.resetAllMocks();
		vi.mocked(createRoleCredentialProvider).mockResolvedValue(stsCall);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('reuses assumed-role credentials across config builds until shortly before they expire', async () => {
		stsCall
			.mockResolvedValueOnce({ ...firstCredentials, expiration: new Date('2026-12-08T11:00:00Z') })
			.mockResolvedValueOnce({
				...secondCredentials,
				expiration: new Date('2026-12-08T12:00:00Z'),
			});
		const connection = new AwsBedrockConnection();
		// A run builds one config for the main model and one for each side model
		const main = connection.toConnection(roleSignIn());
		const side = connection.toConnection(roleSignIn());

		const first = await Promise.all([main.credentialProvider?.(), side.credentialProvider?.()]);
		vi.setSystemTime(new Date('2026-12-08T10:54:00Z'));
		const beforeRenewal = await main.credentialProvider?.();
		vi.setSystemTime(new Date('2026-12-08T10:56:00Z'));
		const afterRenewal = await side.credentialProvider?.();

		expect(first).toEqual([firstCredentials, firstCredentials]);
		expect(beforeRenewal).toEqual(firstCredentials);
		expect(afterRenewal).toEqual(secondCredentials);
		expect(stsCall).toHaveBeenCalledTimes(2);
		expect(main).not.toHaveProperty('accessKeyId');
		expect(createRoleCredentialProvider).toHaveBeenCalledWith({
			...expectedRole,
			stsCredentials: { accessKeyId: 'AKIAENV', secretAccessKey: 'env-secret' },
		});
	});

	it('keeps the credentials of different roles apart', async () => {
		stsCall.mockResolvedValueOnce(firstCredentials).mockResolvedValueOnce(secondCredentials);
		const connection = new AwsBedrockConnection();

		const first = connection.toConnection(roleSignIn());
		const second = connection.toConnection(
			roleSignIn({ ...role, bedrockRoleArn: 'arn:aws:iam::123456789012:role/other' }),
		);

		await expect(first.credentialProvider?.()).resolves.toMatchObject({ accessKeyId: 'ASIA1' });
		await expect(second.credentialProvider?.()).resolves.toMatchObject({ accessKeyId: 'ASIA2' });
	});

	it('reads the identity of the host again after a minute, because it states no expiry', async () => {
		const hostIdentity = vi
			.fn<() => Promise<{ accessKeyId: string; secretAccessKey: string }>>()
			.mockResolvedValueOnce({ accessKeyId: 'ASIAHOST1', secretAccessKey: 'host-1' })
			.mockResolvedValueOnce({ accessKeyId: 'ASIAHOST2', secretAccessKey: 'host-2' });
		vi.mocked(hostCredentialProvider).mockReturnValue(hostIdentity);
		const connection = new AwsBedrockConnection();
		const config = connection.toConnection(readAwsBedrockEnvironment(environment, true));

		await config.credentialProvider?.();
		vi.setSystemTime(new Date('2026-12-08T10:00:59Z'));
		await expect(config.credentialProvider?.()).resolves.toEqual({
			accessKeyId: 'ASIAHOST1',
			secretAccessKey: 'host-1',
		});
		vi.setSystemTime(new Date('2026-12-08T10:01:01Z'));
		await expect(config.credentialProvider?.()).resolves.toEqual({
			accessKeyId: 'ASIAHOST2',
			secretAccessKey: 'host-2',
		});
		expect(hostCredentialProvider).toHaveBeenCalledWith('us-east-1');
	});
});
