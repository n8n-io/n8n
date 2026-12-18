import { getPersonalProject, testDb, testModules } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import {
	CredentialsRepository,
	InstanceCredentialAssignmentRepository,
	SettingsRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { CredentialsService } from '@/credentials/credentials.service';
import { InstanceCredentialBroker } from '@/credentials/instance-credential-broker';
import { License } from '@/license';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import {
	INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
	INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
	INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
	INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
	InstanceAiSettingsService,
} from '@/modules/instance-ai/instance-ai-settings.service';
import { InstanceAiThreadRepository } from '@/modules/instance-ai/repositories/instance-ai-thread.repository';

import { createOwner } from './shared/db/users';
import { initCredentialsTypes } from './shared/utils';

describe('InstanceAiSettingsService (integration)', () => {
	let service: InstanceAiSettingsService;
	let credentialsRepository: CredentialsRepository;
	let assignmentRepository: InstanceCredentialAssignmentRepository;
	let settingsRepository: SettingsRepository;
	let threadRepository: InstanceAiThreadRepository;
	let owner: User;

	const modelUpdate = {
		modelConnection: { type: 'openAiApi', data: { apiKey: 'test-key' } },
		modelName: 'gpt-5',
	};

	beforeAll(async () => {
		await testModules.loadModules(['instance-ai']);
		await testDb.init();
		await initCredentialsTypes();

		// The instance-ai module is not booted here; register its credential uses directly.
		const broker = Container.get(InstanceCredentialBroker);
		broker.registerUse(INSTANCE_AI_MODEL_CREDENTIAL_POLICY);
		broker.registerUse(INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY);
		broker.registerUse(INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY);
		broker.registerUse(INSTANCE_AI_SEARCH_CREDENTIAL_POLICY);

		service = Container.get(InstanceAiSettingsService);
		credentialsRepository = Container.get(CredentialsRepository);
		assignmentRepository = Container.get(InstanceCredentialAssignmentRepository);
		settingsRepository = Container.get(SettingsRepository);
		threadRepository = Container.get(InstanceAiThreadRepository);
		owner = await createOwner();
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await testDb.truncate(['InstanceCredentialAssignment', 'CredentialsEntity', 'Settings']);
		await threadRepository.delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('saves the credential, assignment, and settings together', async () => {
		const result = await service.updateAdminSettings(modelUpdate, owner);

		expect(result.modelCredentialId).toEqual(expect.any(String));
		expect(result.modelName).toBe('gpt-5');
		const credentials = await credentialsRepository.findBy({ usageScope: 'instance' });
		expect(credentials).toHaveLength(1);
		expect(credentials[0].id).toBe(result.modelCredentialId);
		await expect(
			assignmentRepository.findAssignedCredentialId(INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id),
		).resolves.toBe(result.modelCredentialId);
		const persisted = await settingsRepository.findByKey('instanceAi.settings');
		expect(persisted?.value).toContain('"modelName":"gpt-5"');
	});

	it('rolls back the credential and assignment when the settings write fails', async () => {
		vi.spyOn(settingsRepository, 'upsertByKey').mockRejectedValueOnce(
			new Error('settings write failed'),
		);

		await expect(service.updateAdminSettings(modelUpdate, owner)).rejects.toThrow(
			'settings write failed',
		);

		await expect(credentialsRepository.findBy({ usageScope: 'instance' })).resolves.toHaveLength(0);
		await expect(
			assignmentRepository.findAssignedCredentialId(INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id),
		).resolves.toBeNull();
		await expect(settingsRepository.findByKey('instanceAi.settings')).resolves.toBeNull();
	});

	it('keeps the previous credential when a replacing update fails at the settings write', async () => {
		const credential = await Container.get(CredentialsService).createInstanceCredential(
			{
				name: 'n8n Assistant model',
				type: 'openAiApi',
				data: { apiKey: 'test-key' },
				usageScope: 'instance',
			},
			owner,
			{},
		);
		const credentialId = credential.id;
		await assignmentRepository.assignCredential(
			INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id,
			credentialId,
			INSTANCE_AI_MODEL_CREDENTIAL_POLICY.credentialTypes,
		);
		await settingsRepository.upsertByKey(
			'instanceAi.settings',
			JSON.stringify({ modelName: 'gpt-5' }),
			true,
			{},
		);
		const before = await credentialsRepository.findOneByOrFail({ id: credentialId });
		vi.spyOn(settingsRepository, 'upsertByKey').mockRejectedValueOnce(
			new Error('settings write failed'),
		);

		await expect(
			service.updateAdminSettings(
				{
					modelConnection: { type: 'openAiApi', data: { apiKey: 'rotated-key' } },
					modelName: 'gpt-5',
				},
				owner,
			),
		).rejects.toThrow('settings write failed');

		const after = await credentialsRepository.findOneByOrFail({ id: credentialId });
		expect(after.data).toBe(before.data);
		await expect(
			assignmentRepository.findAssignedCredentialId(INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id),
		).resolves.toBe(credentialId);
	});

	it('keeps stored secrets when updating a redacted connection', async () => {
		const created = await service.updateAdminSettings(modelUpdate, owner);

		const updated = await service.updateAdminSettings(
			{
				modelConnection: {
					type: 'openAiApi',
					data: { apiKey: CREDENTIAL_BLANKING_VALUE },
				},
				modelName: 'gpt-5.1',
			},
			owner,
		);

		expect(updated.modelCredentialId).toBe(created.modelCredentialId);
		const credential = await credentialsRepository.findOneByOrFail({
			id: created.modelCredentialId!,
		});
		await expect(
			Container.get(CredentialsService).decrypt(credential, true),
		).resolves.toMatchObject({
			apiKey: 'test-key',
		});
	});

	describe('credential policy', () => {
		const blockCredentialDecrypt = () =>
			vi
				.spyOn(Container.get(PolicyEnforcementService), 'enforceCredentialDecrypt')
				.mockRejectedValue(
					new PolicyViolationError([
						{ kind: 'credential-type-unavailable', checkId: 'test.check', message: 'not allowed' },
					]),
				);

		it('uses no admin model config when the credential policy blocks the assigned model credential', async () => {
			await service.updateAdminSettings(modelUpdate, owner);
			await expect(service.resolveCredentialModelConfig(owner)).resolves.not.toBeNull();
			const enforceCredentialDecrypt = blockCredentialDecrypt();

			await expect(service.resolveCredentialModelConfig(owner)).resolves.toBeNull();
			expect(enforceCredentialDecrypt).toHaveBeenCalledWith(
				expect.objectContaining({ credentialType: 'openAiApi', consumer: null, projectId: null }),
				{ kind: 'system', reason: 'instance-credential' },
			);
		});

		it('fails the check of the saved model with the policy error when the credential policy of the user blocks it', async () => {
			await service.updateAdminSettings(modelUpdate, owner);
			const enforceCredentialDecrypt = blockCredentialDecrypt();

			await expect(service.resolveModelConfigForVerification(owner)).rejects.toThrow(
				PolicyViolationError,
			);
			expect(enforceCredentialDecrypt).toHaveBeenCalledWith(
				expect.objectContaining({ credentialType: 'openAiApi', projectId: null }),
				{ kind: 'user', user: owner },
			);
		});

		// The policy limits sending the secret to the provider, not the settings that manage it
		it('shows the detail of a connection whose type the credential policy blocks for use', async () => {
			await service.updateAdminSettings(
				{
					...modelUpdate,
					modelConnection: {
						type: 'openAiApi',
						data: { apiKey: 'test-key', url: 'https://models.example.com/v1' },
					},
				},
				owner,
			);
			const enforceCredentialDecrypt = blockCredentialDecrypt();

			await expect(service.listInstanceModelCredentials(owner)).resolves.toEqual([
				expect.objectContaining({ detail: 'models.example.com' }),
			]);
			expect(enforceCredentialDecrypt).not.toHaveBeenCalled();
		});

		it.each([
			['the assigned connection', false],
			['the connection that the draft names', true],
		])(
			'refuses to restore redacted fields from %s for verification when the credential policy of the user blocks it',
			async (_case, named) => {
				const { modelCredentialId } = await service.updateAdminSettings(modelUpdate, owner);
				const redacted = {
					...(named ? { id: modelCredentialId } : {}),
					type: 'openAiApi',
					data: { apiKey: CREDENTIAL_BLANKING_VALUE },
				};
				await expect(
					service.resolveModelConnectionForVerification(redacted, owner),
				).resolves.toMatchObject({ data: { apiKey: 'test-key' } });
				const enforceCredentialDecrypt = blockCredentialDecrypt();

				await expect(
					service.resolveModelConnectionForVerification(redacted, owner),
				).rejects.toThrow(PolicyViolationError);
				expect(enforceCredentialDecrypt).toHaveBeenCalledWith(
					expect.objectContaining({ credentialType: 'openAiApi', projectId: null }),
					{ kind: 'user', user: owner },
				);
			},
		);

		it.each([
			// The Settings page names the connection that it edits
			['that the edit names', true],
			['that the edit does not name', false],
		])(
			'updates an assigned connection %s when the credential policy blocks its type for use',
			async (_case, named) => {
				const created = await service.updateAdminSettings(modelUpdate, owner);
				blockCredentialDecrypt();

				const updated = await service.updateAdminSettings(
					{
						modelConnection: {
							...(named ? { id: created.modelCredentialId } : {}),
							type: 'openAiApi',
							data: { apiKey: CREDENTIAL_BLANKING_VALUE },
						},
						modelName: 'gpt-5.1',
					},
					owner,
				);

				expect(updated.modelCredentialId).toBe(created.modelCredentialId);
				expect(updated.modelName).toBe('gpt-5.1');
			},
		);
	});

	it('does not update workflow credentials through the instance-scoped repository update', async () => {
		const workflowCredential = await credentialsRepository.save(
			credentialsRepository.create({
				name: 'Workflow credential',
				type: 'openAiApi',
				data: 'workflow-encrypted',
				usageScope: 'project',
			}),
		);

		// A real clearance, so the row is protected by its usage scope alone, not by the seal.
		const policyCleared = await Container.get(PolicyEnforcementService).enforceCredentialSave(
			{
				credential: { id: workflowCredential.id, type: workflowCredential.type },
				storedCredential: { id: workflowCredential.id, type: workflowCredential.type },
				projectId: null,
			},
			{ kind: 'system', reason: 'integration' },
		);

		const updated = await credentialsRepository.updateInstanceCredential(
			workflowCredential.id,
			{
				id: workflowCredential.id,
				name: 'Hijacked',
				type: workflowCredential.type,
				data: 'other-encrypted',
			},
			{ policyCleared },
		);

		expect(updated).toBeNull();
		await expect(
			credentialsRepository.findOneByOrFail({ id: workflowCredential.id }),
		).resolves.toMatchObject({ name: 'Workflow credential', data: 'workflow-encrypted' });
	});

	it('saves enabled on Enterprise only once a thread exists', async () => {
		vi.spyOn(Container.get(License), 'getPlanName').mockReturnValue('Enterprise');

		await service.loadFromDb();

		expect(service.isInstanceAiEnabled()).toBe(false);
		await expect(settingsRepository.findByKey('instanceAi.settings')).resolves.toBeNull();

		const project = await getPersonalProject(owner);
		await threadRepository.save(
			threadRepository.create({ id: randomUUID(), resourceId: owner.id, projectId: project.id }),
		);
		await service.loadFromDb();

		const persisted = await settingsRepository.findByKey('instanceAi.settings');
		expect(persisted?.value).toContain('"enabled":true');
		expect(service.isInstanceAiEnabled()).toBe(true);
	});
});
