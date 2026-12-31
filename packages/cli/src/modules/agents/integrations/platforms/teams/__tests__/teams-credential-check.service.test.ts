import { mock } from 'vitest-mock-extended';
import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import type { OutboundHttp } from '@n8n/backend-network';

import type { CredentialsHelper } from '@/credentials-helper';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';

import { AgentCredentialLookupService } from '../../../agent-credential-lookup.service';
import { TeamsCredentialCheckService } from '../teams-credential-check.service';

const getBaseMock = vi.fn<(...args: unknown[]) => Promise<object>>();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: async (...args: unknown[]) => await getBaseMock(...args),
}));

const PROJECT_ID = 'project-1';
const CREDENTIAL_ID = 'cred-1';
const CLIENT_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '99999999-8888-7777-6666-555555555555';

const user = mock<User>({ id: 'user-1' });

function enabledSharedPersonalCredentialsFlagGate(): SharedPersonalCredentialsFlagGate {
	const gate = mock<SharedPersonalCredentialsFlagGate>();
	gate.isEnabled.mockResolvedValue(true);
	return gate;
}

const workingCredential = {
	tenantId: TENANT_ID,
	clientId: CLIENT_ID,
	clientSecret: 'a-secret',
};

describe('TeamsCredentialCheckService', () => {
	let credentialsService: ReturnType<typeof mock<CredentialsService>>;
	let credentialsHelper: ReturnType<typeof mock<CredentialsHelper>>;
	let request: ReturnType<typeof vi.fn>;
	let service: TeamsCredentialCheckService;

	const withCredential = (
		data: Record<string, string>,
		type = 'microsoftEntraServicePrincipalApi',
	) => {
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock({ id: CREDENTIAL_ID, type }),
		]);
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			mock({ id: CREDENTIAL_ID, type }),
		]);
		credentialsHelper.getDecrypted.mockResolvedValue(data);
	};

	beforeEach(() => {
		credentialsService = mock<CredentialsService>();
		credentialsHelper = mock<CredentialsHelper>();
		getBaseMock.mockResolvedValue({});
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
		request = vi.fn();
		const outboundHttp = mock<OutboundHttp>();
		outboundHttp.requests.mockReturnValue(mock({ request }) as never);
		service = new TeamsCredentialCheckService(
			new AgentCredentialLookupService(
				credentialsService,
				credentialsHelper,
				enabledSharedPersonalCredentialsFlagGate(),
			),
			outboundHttp,
			mock<Logger>(),
		);
	});

	it('passes when Microsoft issues a token', async () => {
		withCredential(workingCredential);
		request.mockResolvedValue({ statusCode: 200, body: { access_token: 'a-token' } });

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({ status: 'ok' });
	});

	it('asks for a Bot Framework token, which is what the channel needs', async () => {
		withCredential(workingCredential);
		request.mockResolvedValue({ statusCode: 200, body: { access_token: 'a-token' } });

		await service.check(user, PROJECT_ID, CREDENTIAL_ID);

		const [options] = request.mock.calls[0] as [{ url: string; body: string }];
		expect(options.url).toContain(TENANT_ID);
		expect(options.body).toContain('scope=https%3A%2F%2Fapi.botframework.com%2F.default');
		expect(options.body).toContain('grant_type=client_credentials');
	});

	it('fails when Microsoft refuses the details', async () => {
		withCredential(workingCredential);
		request.mockResolvedValue({ statusCode: 401, body: { error: 'invalid_client' } });

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'rejected',
		});
	});

	it('fails when a 200 carries no token, rather than reporting success', async () => {
		withCredential(workingCredential);
		request.mockResolvedValue({ statusCode: 200, body: {} });

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toMatchObject({
			status: 'failed',
		});
	});

	it('reports being unable to reach Microsoft separately from a refusal', async () => {
		withCredential(workingCredential);
		request.mockRejectedValue(new Error('ENOTFOUND'));

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'unreachable',
		});
	});

	it('rejects certificate mode without asking Microsoft, since it stores no secret', async () => {
		withCredential({ ...workingCredential, authentication: 'certificate' });

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'certificate',
		});
		expect(request).not.toHaveBeenCalled();
	});

	it.each([
		['tenant', { clientId: CLIENT_ID, clientSecret: 'a-secret' }],
		['client ID', { tenantId: TENANT_ID, clientSecret: 'a-secret' }],
		['client secret', { tenantId: TENANT_ID, clientId: CLIENT_ID }],
	])('reports a credential missing its %s without asking Microsoft', async (_label, data) => {
		withCredential(data);

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'incomplete',
		});
		expect(request).not.toHaveBeenCalled();
	});

	it('refuses a credential of the wrong type', async () => {
		withCredential(workingCredential, 'slackApi');

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'incomplete',
		});
	});

	it('refuses a credential outside the project', async () => {
		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'incomplete',
		});
		expect(request).not.toHaveBeenCalled();
	});

	it('refuses a non-global Microsoft cloud, which the channel refuses too', async () => {
		withCredential({ ...workingCredential, graphApiBaseUrl: 'https://graph.microsoft.us/' });

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'cloud',
		});
		expect(request).not.toHaveBeenCalled();
	});

	it('accepts the global cloud spelled with a trailing slash', async () => {
		withCredential({ ...workingCredential, graphApiBaseUrl: 'https://graph.microsoft.com/' });
		request.mockResolvedValue({ statusCode: 200, body: { access_token: 'a-token' } });

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({ status: 'ok' });
	});

	it('trims the credential fields, as the channel does before using them', async () => {
		withCredential({
			tenantId: ` ${TENANT_ID} `,
			clientId: ` ${CLIENT_ID} `,
			clientSecret: ' a-secret ',
		});
		request.mockResolvedValue({ statusCode: 200, body: { access_token: 'a-token' } });

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({ status: 'ok' });

		const [options] = request.mock.calls[0] as [{ url: string; body: string }];
		expect(options.url).toContain(TENANT_ID);
		expect(options.body).toContain(`client_id=${CLIENT_ID}`);
	});

	it('bounds the wait, so a stalled Microsoft does not hang the step', async () => {
		withCredential(workingCredential);
		request.mockResolvedValue({ statusCode: 200, body: { access_token: 'a-token' } });

		await service.check(user, PROJECT_ID, CREDENTIAL_ID);

		const [options] = request.mock.calls[0] as [{ timeout?: number }];
		expect(options.timeout).toBeGreaterThan(0);
		expect(options.timeout).toBeLessThanOrEqual(60_000);
	});

	it('refuses a credential the caller may not use, without asking Microsoft', async () => {
		withCredential(workingCredential);
		// Visible to the project, but not shared with this user.
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);

		expect(await service.check(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
			status: 'failed',
			reason: 'incomplete',
		});
		expect(request).not.toHaveBeenCalled();
		expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
	});

	it('never returns the client secret', async () => {
		withCredential(workingCredential);
		request.mockResolvedValue({ statusCode: 200, body: { access_token: 'a-token' } });

		expect(JSON.stringify(await service.check(user, PROJECT_ID, CREDENTIAL_ID))).not.toContain(
			'a-secret',
		);
	});

	describe('checkFileAccess', () => {
		const tokenWithRoles = (roles: string[]) =>
			[{ alg: 'RS256' }, { roles }]
				.map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
				.concat('signature')
				.join('.');

		it('reports approved when the Graph token carries every permission', async () => {
			withCredential(workingCredential);
			request.mockResolvedValue({
				statusCode: 200,
				body: {
					access_token: tokenWithRoles([
						'Files.Read.All',
						'User.ReadBasic.All',
						'Team.ReadBasic.All',
						'Channel.ReadBasic.All',
					]),
				},
			});

			expect(await service.checkFileAccess(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
				status: 'approved',
			});
			const [options] = request.mock.calls[0] as [{ body: string }];
			expect(options.body).toContain('scope=https%3A%2F%2Fgraph.microsoft.com%2F.default');
		});

		it('reports not approved while the token lacks any permission', async () => {
			withCredential(workingCredential);
			request.mockResolvedValue({
				statusCode: 200,
				body: { access_token: tokenWithRoles(['Files.Read.All']) },
			});

			expect(await service.checkFileAccess(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
				status: 'notApproved',
			});
		});

		it('reports unknown when Microsoft issues no token', async () => {
			withCredential(workingCredential);
			request.mockResolvedValue({ statusCode: 401, body: {} });

			expect(await service.checkFileAccess(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
				status: 'unknown',
			});
		});

		it('reports unknown when Microsoft cannot be reached', async () => {
			withCredential(workingCredential);
			request.mockRejectedValue(new Error('ECONNRESET'));

			expect(await service.checkFileAccess(user, PROJECT_ID, CREDENTIAL_ID)).toEqual({
				status: 'unknown',
			});
		});
	});
});
