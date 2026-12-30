import { mock } from 'vitest-mock-extended';

import type { CredentialsEntity, User } from '@n8n/db';
import type { IWorkflowExecuteAdditionalData } from 'n8n-workflow';

import type { CredentialsHelper } from '@/credentials-helper';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';

import { AgentCredentialLookupService } from '../agent-credential-lookup.service';

const additionalData = mock<IWorkflowExecuteAdditionalData>();
const getBaseMock = vi.fn<(...args: unknown[]) => Promise<IWorkflowExecuteAdditionalData>>();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: async (...args: unknown[]) => await getBaseMock(...args),
}));

const PROJECT_ID = 'project-1';
const CREDENTIAL_ID = 'cred-1';
const TYPE = 'microsoftEntraServicePrincipalApi';
const SYSTEM_ACTOR = { kind: 'system', reason: 'integration' };

describe('AgentCredentialLookupService', () => {
	let credentialsService: ReturnType<typeof mock<CredentialsService>>;
	let credentialsHelper: ReturnType<typeof mock<CredentialsHelper>>;
	let sharedPersonalCredentialsFlagGate: ReturnType<typeof mock<SharedPersonalCredentialsFlagGate>>;
	let service: AgentCredentialLookupService;

	/** Asserts the credential was decrypted through CredentialsHelper as `actor`. */
	const expectDecryptedAs = (credential: Partial<CredentialsEntity>, actor: unknown) => {
		expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
			additionalData,
			{ id: credential.id, name: credential.name },
			TYPE,
			'internal',
			undefined,
			undefined,
			undefined,
			{ actor },
		);
	};

	beforeEach(() => {
		vi.clearAllMocks();
		getBaseMock.mockResolvedValue(additionalData);
		credentialsService = mock<CredentialsService>();
		credentialsHelper = mock<CredentialsHelper>();
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
		credentialsHelper.getDecrypted.mockResolvedValue({ clientId: 'a-client' });
		sharedPersonalCredentialsFlagGate = mock<SharedPersonalCredentialsFlagGate>();
		sharedPersonalCredentialsFlagGate.isEnabled.mockResolvedValue(true);
		service = new AgentCredentialLookupService(
			credentialsService,
			credentialsHelper,
			sharedPersonalCredentialsFlagGate,
		);
	});

	it('finds a credential belonging to the project', async () => {
		const wanted = mock<CredentialsEntity>({ id: CREDENTIAL_ID, name: 'Teams', type: TYPE });
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: 'another-cred', type: TYPE }),
			wanted,
		]);

		expect(await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE)).toEqual({
			clientId: 'a-client',
		});
		// Asserted by identity: decrypt is stubbed, so a wrong pick would still
		// return the expected object.
		expectDecryptedAs(wanted, SYSTEM_ACTOR);
	});

	it('finds a credential shared globally rather than through the project', async () => {
		const wanted = mock<CredentialsEntity>({ id: CREDENTIAL_ID, name: 'Teams', type: TYPE });
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([
			mock<CredentialsEntity>({ id: 'another-cred', type: TYPE }),
			wanted,
		]);

		expect(await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE)).toEqual({
			clientId: 'a-client',
		});
		expectDecryptedAs(wanted, SYSTEM_ACTOR);
	});

	it('resolves expressions, so a field set to an external secret reaches the caller as its value', async () => {
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: CREDENTIAL_ID, type: TYPE }),
		]);
		// CredentialsHelper is what resolves `={{ $secrets.vault.key }}`; a plain
		// decrypt returns the expression text.
		credentialsHelper.getDecrypted.mockResolvedValue({ clientSecret: 'the-secret-value' });

		expect(await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE)).toEqual({
			clientSecret: 'the-secret-value',
		});
		expect(getBaseMock).toHaveBeenCalledWith({ projectId: PROJECT_ID, userId: undefined });
		expect(credentialsService.decryptForUse).not.toHaveBeenCalled();
		expect(credentialsService.decrypt).not.toHaveBeenCalled();
	});

	it('returns a policy refusal from the consuming project', async () => {
		const credential = mock<CredentialsEntity>({ id: CREDENTIAL_ID, name: 'Teams', type: TYPE });
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([credential]);
		const refusal = new Error('Credential type is not available');
		credentialsHelper.getDecrypted.mockRejectedValue(refusal);

		await expect(service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE)).rejects.toBe(refusal);
		expectDecryptedAs(credential, SYSTEM_ACTOR);
		expect(credentialsService.decrypt).not.toHaveBeenCalled();
	});

	it('leaves the global credentials unread when the project already has it', async () => {
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: CREDENTIAL_ID, type: TYPE }),
		]);

		await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE);

		// The global query reads every global credential, data column included.
		expect(credentialsService.findAllGlobalCredentialIds).not.toHaveBeenCalled();
	});

	it('refuses a credential of another type', async () => {
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: CREDENTIAL_ID, type: 'slackApi' }),
		]);

		expect(await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE)).toBeNull();
		expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
	});

	it('refuses a credential visible to neither', async () => {
		expect(await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE)).toBeNull();
		expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
	});

	it('falls back to the acting user personal route when project and global miss', async () => {
		credentialsService.findPersonalRouteCredentials.mockResolvedValue([
			{ id: CREDENTIAL_ID, name: 'Personal Teams', type: TYPE },
		]);

		expect(
			await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE, undefined, 'publisher-1'),
		).toEqual({ clientId: 'a-client' });
		expect(credentialsService.findPersonalRouteCredentials).toHaveBeenCalledWith(
			'publisher-1',
			PROJECT_ID,
			[CREDENTIAL_ID],
		);
		expectDecryptedAs({ id: CREDENTIAL_ID, name: 'Personal Teams' }, SYSTEM_ACTOR);
	});

	it('does not consult the acting user when the project already carries the credential', async () => {
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: CREDENTIAL_ID, name: 'Project Teams', type: TYPE }),
		]);

		expect(
			await service.decryptForProject(PROJECT_ID, CREDENTIAL_ID, TYPE, undefined, 'publisher-1'),
		).toEqual({ clientId: 'a-client' });
		expect(credentialsService.findPersonalRouteCredentials).not.toHaveBeenCalled();
	});

	describe('decryptForUser', () => {
		const user = mock<User>({ id: 'user-1' });

		it('decrypts a personal-route credential even when project and global lists do not carry it', async () => {
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: CREDENTIAL_ID, name: 'Personal Teams', type: TYPE },
			] as never);

			expect(await service.decryptForUser(user, PROJECT_ID, CREDENTIAL_ID, TYPE)).toEqual({
				clientId: 'a-client',
			});
			expectDecryptedAs({ id: CREDENTIAL_ID, name: 'Personal Teams' }, { kind: 'user', user });
			// Expressions resolve in the user's context, as for a workflow they run.
			expect(getBaseMock).toHaveBeenCalledWith({ projectId: PROJECT_ID, userId: 'user-1' });
			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
				projectId: PROJECT_ID,
				excludeResolvable: true,
			});
			expect(credentialsService.findAllCredentialIdsForProject).not.toHaveBeenCalled();
			expect(credentialsService.findAllGlobalCredentialIds).not.toHaveBeenCalled();
		});

		it('refuses a credential of another type', async () => {
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: CREDENTIAL_ID, name: 'Personal Slack', type: 'slackApi' },
			] as never);

			expect(await service.decryptForUser(user, PROJECT_ID, CREDENTIAL_ID, TYPE)).toBeNull();
			expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
		});

		it('refuses a credential that is not in the usable list', async () => {
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([] as never);

			expect(await service.decryptForUser(user, PROJECT_ID, CREDENTIAL_ID, TYPE)).toBeNull();
			expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
		});
	});
});
