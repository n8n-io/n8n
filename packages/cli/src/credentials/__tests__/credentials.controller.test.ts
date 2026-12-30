import type { Response } from 'express';
import type { MockInstance } from 'vitest';
vi.mock('@/generic-helpers', () => ({
	validateEntity: vi.fn(),
}));

import type { CredentialsGetManyRequestQuery, CredentialsGetOneRequestQuery } from '@n8n/api-types';
import type { LicenseState } from '@n8n/backend-common';
import type {
	AuthenticatedRequest,
	ICredentialsDb,
	Project,
	SharedCredentials,
	SharedCredentialsRepository,
	CredentialsEntity,
	CredentialsRepository,
} from '@n8n/db';
import { GLOBAL_OWNER_ROLE, GLOBAL_MEMBER_ROLE } from '@n8n/db';
import type { Scope } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, NotFoundError } from '@n8n/errors';
import * as checkAccess from '@/permissions.ee/check-access';
import type { CredentialRequest } from '@/requests';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';

import { createNewCredentialsPayload, createdCredentialsWithScopes } from './credentials.test-data';
import type { CredentialDependencyService } from '../credential-dependency.service';
import type { CredentialsFinderService } from '@n8n/backend-services';
import { CredentialsController } from '../credentials.controller';
import { CredentialsService } from '../credentials.service';
import type { EnterpriseCredentialsService } from '../credentials.service.ee';
import * as validation from '../validation';

const originalValidateExternalSecretsPermissions = validation.validateExternalSecretsPermissions;

describe('CredentialsController', () => {
	type ControllerEventService = ConstructorParameters<typeof CredentialsController>[9];
	const eventService = mock<ControllerEventService>();
	const sharedCredentialsRepository = mock<SharedCredentialsRepository>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	const licenseState = mock<LicenseState>();
	const credentialsOverwrites = mock<ConstructorParameters<typeof CredentialsController>[12]>();

	// Mock the credentialsRepository with a working create method
	const credentialsRepository = mock<CredentialsRepository>();

	// real CredentialsService instance with mocked dependencies
	const credentialsService = new CredentialsService(
		credentialsRepository,
		mock<CredentialDependencyService>(),
		mock(), // sharedCredentialsRepository
		mock(), // ownershipService
		mock(), // logger
		mock(), // errorReporter
		mock(), // credentialsTester
		mock(), // externalHooks
		mock(), // credentialTypes
		mock(), // projectRepository
		mock(), // projectService
		mock(), // roleService
		mock(), // userRepository
		mock(), // credentialsFinderService
		mock(), // credentialsHelper
		mock(), // credentialsOverwrites
		mock(), // externalSecretsConfig
		mock(), // externalSecretsProviderAccessCheckService
		mock(), // connectionStatusProxy
		mock(), // instanceCredentialAssignmentRepository
		mock(), // instanceCredentialUseRegistry
		mock(), // dbLockService
		mock(), // eventService
		mock(), // transactionRunner
		mock(), // policyEnforcementService
		mock(), // credentialsPermissionChecker
		mock(), // credentialRestrictions
		mock(), // sharedPersonalCredentialsFlagGate
	);

	// Spy on methods that need to be mocked in tests
	// This allows us to mock specific behavior while keeping real implementations
	// for isChangingExternalSecretExpression and validateExternalSecretsPermissions
	let decryptSpy: MockInstance;
	let createEncryptedDataSpy: MockInstance;
	let prepareUpdateDataSpy: MockInstance;
	let getCredentialScopesSpy: MockInstance;
	let updateSpy: MockInstance;
	let createUnmanagedCredentialSpy: MockInstance;
	let ensureCanManageEndUserCredentialSpy: MockInstance;
	let ensureEndUserCredentialAllowedInProjectSpy: MockInstance;
	let findCredentialOwningProjectSpy: MockInstance;
	let emitSpy: MockInstance;

	const enterpriseCredentialsService = mock<EnterpriseCredentialsService>();
	const sharedPersonalCredentialsFlagGate = mock<SharedPersonalCredentialsFlagGate>();
	const credentialsController = new CredentialsController(
		mock(),
		credentialsService,
		enterpriseCredentialsService,
		mock(),
		licenseState,
		mock(),
		mock(),
		sharedCredentialsRepository,
		mock(),
		eventService,
		credentialsFinderService,
		mock(), // connectionStatusProxy
		credentialsOverwrites,
		sharedPersonalCredentialsFlagGate,
	);

	let req: AuthenticatedRequest;
	const res = mock<Response>();
	beforeAll(() => {
		req = { user: { id: '123' } } as AuthenticatedRequest;
	});

	beforeEach(() => {
		vi.resetAllMocks();
		decryptSpy = vi.spyOn(credentialsService, 'decrypt');
		createEncryptedDataSpy = vi.spyOn(credentialsService, 'createEncryptedData');
		prepareUpdateDataSpy = vi.spyOn(credentialsService, 'prepareUpdateData');
		getCredentialScopesSpy = vi.spyOn(credentialsService, 'getCredentialScopes');
		updateSpy = vi.spyOn(credentialsService, 'update');
		createUnmanagedCredentialSpy = vi.spyOn(credentialsService, 'createUnmanagedCredential');
		// stubbed by default: the scope check needs real role/project data that unit tests don't wire up
		ensureCanManageEndUserCredentialSpy = vi
			.spyOn(credentialsService, 'ensureCanManageEndUserCredential')
			.mockResolvedValue(undefined);
		// stubbed by default: the project-type check needs real project data that unit tests don't wire up
		ensureEndUserCredentialAllowedInProjectSpy = vi
			.spyOn(credentialsService, 'ensureEndUserCredentialAllowedInProject')
			.mockReturnValue(undefined);
		// stubbed by default: backed by connectionStatusProxy, which unit tests don't wire up
		vi.spyOn(credentialsService, 'populateConnectedByMe').mockResolvedValue(undefined);
		findCredentialOwningProjectSpy = sharedCredentialsRepository.findCredentialOwningProject;
		emitSpy = eventService.emit;
		// Set up credentialsRepository.create to return the input data
		credentialsRepository.create.mockImplementation((data) => data as CredentialsEntity);
	});

	describe('getProjectCredentials', () => {
		it.each(['true', 'false', undefined] as const)(
			'requests agent credential restrictions only when forAgent is true (forAgent=%s)',
			async (forAgent) => {
				sharedPersonalCredentialsFlagGate.isEnabled.mockResolvedValue(true);
				const fixed = mock<
					Awaited<ReturnType<CredentialsService['getCredentialsAUserCanUseInAWorkflow']>>[number]
				>({ id: 'fixed', isResolvable: false });
				const getUsableCredentials = vi
					.spyOn(credentialsService, 'getCredentialsAUserCanUseInAWorkflow')
					.mockResolvedValue([fixed]);
				const request = mock<CredentialRequest.ForWorkflow>({
					user: req.user,
					query: { projectId: 'project-1', forAgent, forAssistant: undefined },
				});

				await expect(credentialsController.getProjectCredentials(request)).resolves.toEqual([
					fixed,
				]);
				expect(getUsableCredentials).toHaveBeenCalledWith(request.user, {
					projectId: 'project-1',
					excludeResolvable: forAgent === 'true',
				});
			},
		);

		it.each([true, false] as const)(
			'excludes the personal route for agents only while the flag is off (flagEnabled=%s)',
			async (flagEnabled) => {
				sharedPersonalCredentialsFlagGate.isEnabled.mockResolvedValue(flagEnabled);
				const getUsableCredentials = vi
					.spyOn(credentialsService, 'getCredentialsAUserCanUseInAWorkflow')
					.mockResolvedValue([]);
				const request = mock<CredentialRequest.ForWorkflow>({
					user: req.user,
					query: { projectId: 'project-1', forAgent: 'true', forAssistant: undefined },
				});

				await credentialsController.getProjectCredentials(request);

				expect(getUsableCredentials).toHaveBeenCalledWith(request.user, {
					projectId: 'project-1',
					excludeResolvable: true,
					...(flagEnabled ? {} : { excludePersonalRoute: true }),
				});
			},
		);

		it('does not consult the flag when forAgent is not true', async () => {
			const getUsableCredentials = vi
				.spyOn(credentialsService, 'getCredentialsAUserCanUseInAWorkflow')
				.mockResolvedValue([]);
			const request = mock<CredentialRequest.ForWorkflow>({
				user: req.user,
				query: { projectId: 'project-1', forAgent: undefined, forAssistant: undefined },
			});

			await credentialsController.getProjectCredentials(request);

			expect(getUsableCredentials).toHaveBeenCalledWith(request.user, {
				projectId: 'project-1',
				excludeResolvable: false,
			});
			expect(sharedPersonalCredentialsFlagGate.isEnabled).not.toHaveBeenCalled();
		});
	});

	describe('getOne', () => {
		type GetOneResult = Awaited<ReturnType<CredentialsService['getOne']>>;
		const decrypted = {
			id: 'cred-1',
			name: 'GitHub',
			type: 'githubApi',
			data: { accessToken: '__n8n_BLANK_VALUE__' },
		} as unknown as GetOneResult;
		const metadataOnly = { id: 'cred-1', name: 'GitHub', type: 'githubApi' } as GetOneResult;
		const requestFor = () =>
			mock<CredentialRequest.Get>({ user: req.user, params: { credentialId: 'cred-1' } });
		const query = (includeData: boolean) => ({ includeData }) as CredentialsGetOneRequestQuery;

		beforeEach(() => {
			licenseState.isSharingLicensed.mockReturnValue(false);
			getCredentialScopesSpy.mockResolvedValue([]);
		});

		it('should emit `credentials-data-read` when the decrypted data is returned', async () => {
			vi.spyOn(credentialsService, 'getOne').mockResolvedValue(decrypted);

			const result = await credentialsController.getOne(requestFor(), res, 'cred-1', query(true));

			expect(result).toMatchObject({ id: 'cred-1', data: { accessToken: '__n8n_BLANK_VALUE__' } });
			expect(emitSpy).toHaveBeenCalledWith('credentials-data-read', {
				user: req.user,
				credentialType: 'githubApi',
				credentialId: 'cred-1',
				publicApi: false,
			});
		});

		it('should not emit when the data was not requested', async () => {
			vi.spyOn(credentialsService, 'getOne').mockResolvedValue(metadataOnly);

			await credentialsController.getOne(requestFor(), res, 'cred-1', query(false));

			expect(emitSpy).not.toHaveBeenCalledWith('credentials-data-read', expect.anything());
		});

		it('should not emit when the user may only read the credential and no data is returned', async () => {
			vi.spyOn(credentialsService, 'getOne').mockResolvedValue(metadataOnly);

			await credentialsController.getOne(requestFor(), res, 'cred-1', query(true));

			expect(emitSpy).not.toHaveBeenCalledWith('credentials-data-read', expect.anything());
		});

		it('should not emit when the response fails after the data was decrypted', async () => {
			vi.spyOn(credentialsService, 'getOne').mockResolvedValue(decrypted);
			getCredentialScopesSpy.mockRejectedValue(new Error('scopes unavailable'));

			await expect(
				credentialsController.getOne(requestFor(), res, 'cred-1', query(true)),
			).rejects.toThrow('scopes unavailable');

			expect(emitSpy).not.toHaveBeenCalled();
		});

		describe('with sharing licensed', () => {
			type GetOneForUserResult = Awaited<ReturnType<EnterpriseCredentialsService['getOneForUser']>>;

			beforeEach(() => {
				licenseState.isSharingLicensed.mockReturnValue(true);
			});

			it('should emit `credentials-data-read` when the decrypted data is returned', async () => {
				enterpriseCredentialsService.getOneForUser.mockResolvedValue(
					decrypted as unknown as GetOneForUserResult,
				);

				await credentialsController.getOne(requestFor(), res, 'cred-1', query(true));

				expect(enterpriseCredentialsService.getOneForUser).toHaveBeenCalledWith(
					req.user,
					'cred-1',
					true,
				);
				expect(emitSpy).toHaveBeenCalledWith('credentials-data-read', {
					user: req.user,
					credentialType: 'githubApi',
					credentialId: 'cred-1',
					publicApi: false,
				});
			});

			it('should not emit when no data is returned', async () => {
				enterpriseCredentialsService.getOneForUser.mockResolvedValue(
					metadataOnly as unknown as GetOneForUserResult,
				);

				await credentialsController.getOne(requestFor(), res, 'cred-1', query(true));

				expect(emitSpy).not.toHaveBeenCalledWith('credentials-data-read', expect.anything());
			});
		});
	});

	describe('getMany', () => {
		type GetManyResult = Awaited<ReturnType<CredentialsService['getMany']>>;
		const withData = (id: string) =>
			({ id, type: 'githubApi', data: { accessToken: '__n8n_BLANK_VALUE__' } }) as unknown;
		const requestFor = () =>
			mock<CredentialRequest.GetMany>({ user: req.user, listQueryOptions: {} });
		const query = (includeData: boolean) => ({ includeData }) as CredentialsGetManyRequestQuery;

		it('should emit one `credentials-list-data-read` for the credentials that carry data', async () => {
			vi.spyOn(credentialsService, 'getMany').mockResolvedValue([
				withData('cred-1'),
				{ id: 'cred-2', type: 'githubApi' },
				withData('cred-3'),
			] as GetManyResult);

			await credentialsController.getMany(requestFor(), res, query(true));

			expect(emitSpy).toHaveBeenCalledTimes(1);
			expect(emitSpy).toHaveBeenCalledWith('credentials-list-data-read', {
				user: req.user,
				credentialIds: ['cred-1', 'cred-3'],
				credentialCount: 2,
				chunk: 1,
				chunkCount: 1,
				publicApi: false,
			});
		});

		it('passes the request for restrictions to the service', async () => {
			const getMany = vi.spyOn(credentialsService, 'getMany').mockResolvedValue([]);

			await credentialsController.getMany(requestFor(), res, {
				includeRestrictions: true,
			} as CredentialsGetManyRequestQuery);

			expect(getMany).toHaveBeenCalledWith(
				req.user,
				expect.objectContaining({ includeRestrictions: true }),
			);
		});

		it('should split the ids into chunks of 100 and record every id', async () => {
			const many = Array.from({ length: 120 }, (_, i) => withData(`cred-${i}`));
			vi.spyOn(credentialsService, 'getMany').mockResolvedValue(many as GetManyResult);

			await credentialsController.getMany(requestFor(), res, query(true));

			expect(emitSpy).toHaveBeenCalledTimes(2);
			const payloads = emitSpy.mock.calls.map(
				([, payload]) =>
					payload as {
						credentialIds: string[];
						credentialCount: number;
						chunk: number;
						chunkCount: number;
					},
			);
			expect(payloads[0]).toMatchObject({ credentialCount: 120, chunk: 1, chunkCount: 2 });
			expect(payloads[0].credentialIds).toHaveLength(100);
			expect(payloads[1]).toMatchObject({ credentialCount: 120, chunk: 2, chunkCount: 2 });
			expect(payloads[1].credentialIds).toHaveLength(20);
			expect([...payloads[0].credentialIds, ...payloads[1].credentialIds]).toEqual(
				many.map((c) => (c as { id: string }).id),
			);
		});

		it('should not emit when the data was not requested', async () => {
			vi.spyOn(credentialsService, 'getMany').mockResolvedValue([
				{ id: 'cred-1', type: 'githubApi' },
			] as GetManyResult);

			await credentialsController.getMany(requestFor(), res, query(false));

			expect(emitSpy).not.toHaveBeenCalled();
		});

		it('should not emit when no credential carries data', async () => {
			vi.spyOn(credentialsService, 'getMany').mockResolvedValue([
				{ id: 'cred-1', type: 'githubApi' },
			] as GetManyResult);

			await credentialsController.getMany(requestFor(), res, query(true));

			expect(emitSpy).not.toHaveBeenCalled();
		});
	});

	describe('createCredentials', () => {
		it('should create new credentials and emit "credentials-created"', async () => {
			const newCredentialsPayload = createNewCredentialsPayload();

			req.body = newCredentialsPayload;

			const { data, ...payloadWithoutData } = newCredentialsPayload;

			const createdCredentials = createdCredentialsWithScopes(payloadWithoutData);

			const projectOwningCredentialData = mock<Project>({
				id: newCredentialsPayload.projectId,
				type: 'team',
			});

			createUnmanagedCredentialSpy.mockResolvedValue(createdCredentials);

			findCredentialOwningProjectSpy.mockResolvedValue(projectOwningCredentialData);

			// Act

			const newApiKey = await credentialsController.createCredentials(
				req,
				res,
				newCredentialsPayload,
			);

			// Assert

			expect(createUnmanagedCredentialSpy).toHaveBeenCalledWith(newCredentialsPayload, req.user);
			expect(findCredentialOwningProjectSpy).toHaveBeenCalledWith(createdCredentials.id);
			expect(emitSpy).toHaveBeenCalledTimes(1);
			const [eventName, eventPayload] = emitSpy.mock.calls[0];
			expect(eventName).toBe('credentials-created');
			expect(eventPayload).toMatchObject({
				credentialId: createdCredentials.id,
				credentialType: createdCredentials.type,
				projectId: projectOwningCredentialData.id,
				projectType: projectOwningCredentialData.type,
				publicApi: false,
				uiContext: newCredentialsPayload.uiContext,
				isDynamic: false,
				jweEnabled: false,
			});
			expect((eventPayload as { user: { id: string } }).user.id).toBe('123');

			expect(newApiKey).toEqual(createdCredentials);
		});

		it.each([null, 'Production reports'])(
			'emits the saved description length for %s',
			async (description) => {
				const payload = { ...createNewCredentialsPayload(), description: 'Draft description' };
				const { data: _data, ...payloadWithoutData } = payload;
				const created = { ...createdCredentialsWithScopes(payloadWithoutData), description };
				createUnmanagedCredentialSpy.mockResolvedValue(created);
				findCredentialOwningProjectSpy.mockResolvedValue(
					mock<Project>({ id: 'project-1', type: 'team' }),
				);

				await credentialsController.createCredentials(req, res, payload);

				const [, eventPayload] = emitSpy.mock.calls[0];
				expect(eventPayload).toMatchObject({
					credentialDescriptionLength: description?.length ?? 0,
				});
				expect(eventPayload).not.toHaveProperty('description');
				expect(eventPayload).not.toHaveProperty('credentialDescription');
			},
		);

		it('should emit "credentials-created" with jweEnabled true when payload enables JWE', async () => {
			const newCredentialsPayload = createNewCredentialsPayload({
				data: { clientId: 'cid', jweEnabled: true },
			});

			req.body = newCredentialsPayload;

			const { data, ...payloadWithoutData } = newCredentialsPayload;
			const createdCredentials = createdCredentialsWithScopes(payloadWithoutData);

			createUnmanagedCredentialSpy.mockResolvedValue(createdCredentials);
			findCredentialOwningProjectSpy.mockResolvedValue(mock<Project>());

			await credentialsController.createCredentials(req, res, newCredentialsPayload);

			const [eventName, eventPayload] = emitSpy.mock.calls[0];
			expect(eventName).toBe('credentials-created');
			expect(eventPayload).toMatchObject({ jweEnabled: true });
		});

		it('should emit "credentials-created" with managed-auth flags derived from overwrites', async () => {
			const newCredentialsPayload = createNewCredentialsPayload();
			req.body = newCredentialsPayload;
			const { data, ...payloadWithoutData } = newCredentialsPayload;
			const createdCredentials = createdCredentialsWithScopes(payloadWithoutData);

			createUnmanagedCredentialSpy.mockResolvedValue(createdCredentials);
			findCredentialOwningProjectSpy.mockResolvedValue(mock<Project>());
			credentialsOverwrites.supportsManagedAuth.mockReturnValue(true);
			credentialsOverwrites.usesManagedAuth.mockReturnValue(true);

			await credentialsController.createCredentials(req, res, newCredentialsPayload);

			expect(credentialsOverwrites.supportsManagedAuth).toHaveBeenCalledWith(
				createdCredentials.type,
			);
			expect(credentialsOverwrites.usesManagedAuth).toHaveBeenCalledWith(
				createdCredentials.type,
				newCredentialsPayload.data,
			);
			const [, eventPayload] = emitSpy.mock.calls[0];
			expect(eventPayload).toMatchObject({ supportsManagedAuth: true, usesManagedAuth: true });
		});

		it('should emit "private-credential-created" when credential is created as resolvable', async () => {
			const newCredentialsPayload = createNewCredentialsPayload();
			req.body = newCredentialsPayload;
			const { data, ...payloadWithoutData } = newCredentialsPayload;
			const createdCredentials = createdCredentialsWithScopes({
				...payloadWithoutData,
				isResolvable: true,
			});
			const project = mock<Project>({ id: 'p1', type: 'team' });

			createUnmanagedCredentialSpy.mockResolvedValue(createdCredentials);
			findCredentialOwningProjectSpy.mockResolvedValue(project);

			await credentialsController.createCredentials(req, res, newCredentialsPayload);

			expect(emitSpy).toHaveBeenCalledWith('private-credential-created', {
				user: req.user,
				credentialType: createdCredentials.type,
				credentialId: createdCredentials.id,
				projectId: project.id,
				projectType: project.type,
			});
		});

		it('should not emit "private-credential-created" when credential is not resolvable', async () => {
			const newCredentialsPayload = createNewCredentialsPayload();
			req.body = newCredentialsPayload;
			const { data, ...payloadWithoutData } = newCredentialsPayload;
			const createdCredentials = createdCredentialsWithScopes(payloadWithoutData);

			createUnmanagedCredentialSpy.mockResolvedValue(createdCredentials);
			findCredentialOwningProjectSpy.mockResolvedValue(mock<Project>());

			await credentialsController.createCredentials(req, res, newCredentialsPayload);

			const emittedEventNames = emitSpy.mock.calls.map((call) => call[0]);
			expect(emittedEventNames).not.toContain('private-credential-created');
		});
	});

	describe('updateCredentials', () => {
		const credentialId = 'cred-123';
		const existingCredential = mock<CredentialsEntity>({
			id: credentialId,
			name: 'Test Credential',
			description: null,
			type: 'apiKey',
			isGlobal: false,
			isManaged: false,
			isResolvable: false,
			shared: [
				{
					role: 'credential:owner',
					projectId: 'WHwt9vP3keCUvmB5',
					credentialsId: credentialId,
				} as SharedCredentials,
			],
		});

		const getEncryptedCredential = (isResolvable = false): ICredentialsDb => ({
			name: 'Updated Credential',
			type: 'apiKey',
			data: 'encrypted-data',
			id: credentialId,
			createdAt: new Date(),
			updatedAt: new Date(),
			isResolvable,
		});

		beforeEach(() => {
			decryptSpy.mockResolvedValue({ apiKey: 'test-key' });
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential());
			getCredentialScopesSpy.mockResolvedValue([
				'credential:read' as Scope,
				'credential:update' as Scope,
			]);
		});

		it('should not allow owner to set isGlobal to true if not licensed', async () => {
			// ARRANGE
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isGlobal: true,
				},
			} as unknown as CredentialRequest.Update;

			licenseState.isSharingLicensed.mockReturnValue(false);

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);

			// ACT
			await expect(credentialsController.updateCredentials(ownerReq)).rejects.toThrowError(
				'You are not licensed for sharing credentials',
			);

			// ASSERT
			expect(updateSpy).not.toHaveBeenCalled();
		});

		it('should allow owner to set isGlobal to true if licensed', async () => {
			// ARRANGE
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isGlobal: true,
				},
			} as unknown as CredentialRequest.Update;

			licenseState.isSharingLicensed.mockReturnValue(true);

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
			updateSpy.mockResolvedValue({
				...existingCredential,
				name: 'Updated Credential',
				isGlobal: true,
			});

			// ACT
			await credentialsController.updateCredentials(ownerReq);

			// ASSERT
			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.objectContaining({
					isGlobal: true,
				}),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				expect.any(Object),
			);
			expect(emitSpy).toHaveBeenCalledWith('credentials-updated', {
				user: ownerReq.user,
				credentialType: existingCredential.type,
				credentialId: existingCredential.id,
				credentialName: 'Updated Credential',
				credentialDescriptionLength: 0,
				isDynamic: false,
				usesExternalSecrets: false,
				jweEnabled: false,
			});
		});

		it('should accept unchanged false flags when editing an instance credential', async () => {
			const instanceCredential = mock<CredentialsEntity>({
				...existingCredential,
				usageScope: 'instance',
				shared: [],
			});
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isGlobal: false,
					isResolvable: false,
				},
			} as unknown as CredentialRequest.Update;
			credentialsFinderService.findCredentialForUser.mockResolvedValue(instanceCredential);
			prepareUpdateDataSpy.mockResolvedValue(ownerReq.body);
			updateSpy.mockResolvedValue(instanceCredential);

			await expect(credentialsController.updateCredentials(ownerReq)).resolves.toBeDefined();
			expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith(
				credentialId,
				ownerReq.user,
				['credential:update'],
				{ includeInstanceCredentials: true },
			);
		});

		it.each([{ isGlobal: true }, { isResolvable: true }])(
			'should reject converting an instance credential with %o',
			async (flag) => {
				const instanceCredential = mock<CredentialsEntity>({
					...existingCredential,
					usageScope: 'instance',
					shared: [],
				});
				const ownerReq = {
					user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
					params: { credentialId },
					body: {
						name: 'Updated Credential',
						type: 'apiKey',
						data: { apiKey: 'updated-key' },
						isGlobal: false,
						isResolvable: false,
						...flag,
					},
				} as unknown as CredentialRequest.Update;
				credentialsFinderService.findCredentialForUser.mockResolvedValue(instanceCredential);

				await expect(credentialsController.updateCredentials(ownerReq)).rejects.toThrow(
					BadRequestError,
				);
				expect(updateSpy).not.toHaveBeenCalled();
			},
		);

		it('should reject changing the type of an instance credential', async () => {
			const instanceCredential = mock<CredentialsEntity>({
				...existingCredential,
				type: 'apiKey',
				usageScope: 'instance',
				shared: [],
			});
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'httpHeaderAuth',
					data: { name: 'x-api-key', value: 'secret' },
				},
			} as unknown as CredentialRequest.Update;
			credentialsFinderService.findCredentialForUser.mockResolvedValue(instanceCredential);

			await expect(credentialsController.updateCredentials(ownerReq)).rejects.toThrow(
				'Provider connection type cannot be changed',
			);
			expect(prepareUpdateDataSpy).not.toHaveBeenCalled();
		});

		it('should clear the OAuth token when switching a credential to a different auth type', async () => {
			// A previous OAuth connection on `existingCredential.type` must not carry over once
			// the credential is switched to a different auth method (e.g. Service Account -> OAuth).
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'oAuth2Api',
					data: { clientId: 'cid' },
				},
			} as unknown as CredentialRequest.Update;

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
			updateSpy.mockResolvedValue({ ...existingCredential, name: 'Updated Credential' });

			await credentialsController.updateCredentials(ownerReq);

			expect(prepareUpdateDataSpy).toHaveBeenCalledWith(
				ownerReq.user,
				ownerReq.body,
				existingCredential,
				{ clearOauthTokenData: true },
			);
		});

		it('should not clear the OAuth token when the auth type is unchanged', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: existingCredential.type,
					data: { apiKey: 'updated-key' },
				},
			} as unknown as CredentialRequest.Update;

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
			updateSpy.mockResolvedValue({ ...existingCredential, name: 'Updated Credential' });

			await credentialsController.updateCredentials(ownerReq);

			expect(prepareUpdateDataSpy).toHaveBeenCalledWith(
				ownerReq.user,
				ownerReq.body,
				existingCredential,
				{ clearOauthTokenData: false },
			);
		});

		describe('description', () => {
			const updateRequest = (body: Record<string, unknown>) =>
				({
					user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
					params: { credentialId },
					body: {
						name: 'Updated Credential',
						type: 'apiKey',
						data: { apiKey: 'updated-key' },
						...body,
					},
				}) as unknown as CredentialRequest.Update;

			beforeEach(() => {
				credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
				updateSpy.mockResolvedValue({ ...existingCredential, name: 'Updated Credential' });
			});

			it.each([
				[
					'writes a description the payload sends',
					'  Read-only reporting key.  ',
					'Read-only reporting key.',
				],
				['clears a description the payload blanks out', '  ', null],
			])('%s', async (_label, sent, prepared) => {
				const req = updateRequest({ description: sent });
				prepareUpdateDataSpy.mockResolvedValue({ ...req.body, description: prepared });
				updateSpy.mockResolvedValue({ ...existingCredential, description: prepared });

				await credentialsController.updateCredentials(req);

				expect(updateSpy).toHaveBeenCalledWith(
					credentialId,
					expect.objectContaining({ description: prepared }),
					{ kind: 'user', user: req.user },
					expect.anything(),
					expect.any(Object),
				);
				expect(emitSpy).toHaveBeenCalledWith(
					'credentials-updated',
					expect.objectContaining({ credentialDescriptionLength: prepared?.length ?? 0 }),
				);
				const event = emitSpy.mock.calls.find(([name]) => name === 'credentials-updated')?.[1];
				expect(event).not.toHaveProperty('description');
				expect(event).not.toHaveProperty('credentialDescription');
			});

			it('leaves the stored description alone when the payload omits the field', async () => {
				const req = updateRequest({});
				prepareUpdateDataSpy.mockResolvedValue({ ...req.body });
				updateSpy.mockResolvedValue({ ...existingCredential, description: 'Production reports' });

				await credentialsController.updateCredentials(req);

				expect(updateSpy.mock.calls[0][1]).not.toHaveProperty('description');
				expect(emitSpy).toHaveBeenCalledWith(
					'credentials-updated',
					expect.objectContaining({ credentialDescriptionLength: 18 }),
				);
			});
		});

		it('should emit "credentials-updated" with jweEnabled true when JWE is enabled in payload', async () => {
			// ARRANGE
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'oAuth2Api',
					data: { clientId: 'cid', jweEnabled: true },
				},
			} as unknown as CredentialRequest.Update;

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
			updateSpy.mockResolvedValue({
				...existingCredential,
				name: 'Updated Credential',
			});

			// ACT
			await credentialsController.updateCredentials(ownerReq);

			// ASSERT
			expect(emitSpy).toHaveBeenCalledWith(
				'credentials-updated',
				expect.objectContaining({ jweEnabled: true }),
			);
		});

		it('should emit "credentials-updated" with managed-auth flags derived from overwrites', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'oAuth2Api',
					data: { clientId: 'cid' },
				},
			} as unknown as CredentialRequest.Update;

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
			updateSpy.mockResolvedValue({ ...existingCredential, name: 'Updated Credential' });
			credentialsOverwrites.supportsManagedAuth.mockReturnValue(true);
			credentialsOverwrites.usesManagedAuth.mockReturnValue(true);

			await credentialsController.updateCredentials(ownerReq);

			expect(credentialsOverwrites.supportsManagedAuth).toHaveBeenCalledWith(
				existingCredential.type,
			);
			expect(emitSpy).toHaveBeenCalledWith(
				'credentials-updated',
				expect.objectContaining({ supportsManagedAuth: true, usesManagedAuth: true }),
			);
		});

		it('should allow owner to set isGlobal to false if licensed', async () => {
			// ARRANGE
			const globalCredential = mock<CredentialsEntity>({
				...existingCredential,
				isGlobal: true,
			});
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isGlobal: false,
				},
			} as unknown as CredentialRequest.Update;

			licenseState.isSharingLicensed.mockReturnValue(true);

			credentialsFinderService.findCredentialForUser.mockResolvedValue(globalCredential);
			updateSpy.mockResolvedValue({
				...globalCredential,
				isGlobal: false,
			});

			// ACT
			await credentialsController.updateCredentials(ownerReq);

			// ASSERT
			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.objectContaining({
					isGlobal: false,
				}),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				expect.any(Object),
			);
		});

		it('should prevent non-owner from changing isGlobal if licensed', async () => {
			// ARRANGE
			const memberReq = {
				user: { id: 'member-id', role: GLOBAL_MEMBER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isGlobal: true,
				},
			} as unknown as CredentialRequest.Update;

			licenseState.isSharingLicensed.mockReturnValue(true);

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);

			// ACT
			await expect(credentialsController.updateCredentials(memberReq)).rejects.toThrowError(
				'You do not have permission to change global sharing for credentials',
			);

			// ASSERT
			expect(updateSpy).not.toHaveBeenCalled();
		});

		it('should prevent non-owner from changing isGlobal to true', async () => {
			// ARRANGE
			const memberReq = {
				user: { id: 'member-id', role: GLOBAL_MEMBER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isGlobal: false,
				},
			} as unknown as CredentialRequest.Update;

			licenseState.isSharingLicensed.mockReturnValue(true);

			credentialsFinderService.findCredentialForUser.mockResolvedValue({
				...existingCredential,
				isGlobal: true,
			});

			// ACT
			await expect(credentialsController.updateCredentials(memberReq)).rejects.toThrowError(
				'You do not have permission to change global sharing for credentials',
			);

			// ASSERT
			expect(updateSpy).not.toHaveBeenCalled();
		});

		it('should update credential without changing isGlobal when not provided', async () => {
			// ARRANGE
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					// isGlobal not provided
				},
			} as unknown as CredentialRequest.Update;

			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
			updateSpy.mockResolvedValue({
				...existingCredential,
				name: 'Updated Credential',
			});

			// ACT
			await credentialsController.updateCredentials(ownerReq);

			// ASSERT
			// Should not include isGlobal in update when not provided
			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.any(Object),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				expect.any(Object),
			);
			const updatePayload = updateSpy.mock.calls[0][1];
			expect(updatePayload).not.toHaveProperty('isGlobal');
		});

		it('should update isResolvable when provided', async () => {
			// ARRANGE
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isResolvable: true,
				},
			} as unknown as CredentialRequest.Update;

			const existingCredentialWithResolvable = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: false,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				existingCredentialWithResolvable,
			);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(true));
			updateSpy.mockResolvedValue({
				...existingCredentialWithResolvable,
				name: 'Updated Credential',
				isResolvable: true,
			});

			// ACT
			await credentialsController.updateCredentials(ownerReq);

			// ASSERT
			expect(ensureCanManageEndUserCredentialSpy).toHaveBeenCalledTimes(1);
			// switching to end-user must also clear the personal-project gate
			expect(ensureEndUserCredentialAllowedInProjectSpy).toHaveBeenCalledTimes(1);
			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.objectContaining({
					isResolvable: true,
				}),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				expect.any(Object),
			);
		});

		it('should not apply the personal-project gate when switching back to fixed', async () => {
			// ARRANGE
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					isResolvable: false,
				},
			} as unknown as CredentialRequest.Update;

			const existingCredentialWithResolvable = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: true,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				existingCredentialWithResolvable,
			);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(false));
			updateSpy.mockResolvedValue({
				...existingCredentialWithResolvable,
				name: 'Updated Credential',
				isResolvable: false,
			});

			// ACT
			await credentialsController.updateCredentials(ownerReq);

			// ASSERT
			expect(ensureCanManageEndUserCredentialSpy).toHaveBeenCalledTimes(1);
			expect(ensureEndUserCredentialAllowedInProjectSpy).not.toHaveBeenCalled();
		});

		it('should keep existing isResolvable value when not provided', async () => {
			// ARRANGE
			const existingCredentialWithResolvable = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: true,
			});

			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: {
					name: 'Updated Credential',
					type: 'apiKey',
					data: { apiKey: 'updated-key' },
					// isResolvable not provided
				},
			} as unknown as CredentialRequest.Update;

			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				existingCredentialWithResolvable,
			);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(true));
			updateSpy.mockResolvedValue({
				...existingCredentialWithResolvable,
				name: 'Updated Credential',
			});

			// ACT
			await credentialsController.updateCredentials(ownerReq);

			// ASSERT
			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.objectContaining({
					isResolvable: true, // Should keep the existing value
				}),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				expect.any(Object),
			);
		});

		it('should throw error when editing external secret expression without permission', async () => {
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(false);
			const memberReq = {
				user: { id: 'member-id', role: GLOBAL_MEMBER_ROLE },
				params: { credentialId },
				body: {
					data: { apiKey: '{{ $secrets.newKey }}' }, // E.g. changed from $secrets.oldKey
				},
			} as unknown as CredentialRequest.Update;
			const existingCredentialWithSecret = mock<CredentialsEntity>({
				...existingCredential,
			});
			const validateExternalSecretsPermissionsSpy = vi
				.spyOn(validation, 'validateExternalSecretsPermissions')
				.mockImplementation(originalValidateExternalSecretsPermissions);
			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				existingCredentialWithSecret,
			);
			// Mock setup: existing credential already has a secret expression
			decryptSpy.mockResolvedValue({ apiKey: '$secrets.oldKey' });

			await expect(credentialsController.updateCredentials(memberReq)).rejects.toThrow(
				'Lacking permissions to reference external secrets in credentials',
			);
			expect(validateExternalSecretsPermissionsSpy).toHaveBeenCalledWith({
				user: memberReq.user,
				projectId: existingCredential.shared[0].projectId,
				dataToSave: memberReq.body.data,
				decryptedExistingData: { apiKey: '$secrets.oldKey' },
			});
			expect(updateSpy).not.toHaveBeenCalled();
		});

		it('should throw error when adding new external secret expression without permission', async () => {
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(false);
			const memberReq = {
				user: { id: 'member-id', role: GLOBAL_MEMBER_ROLE },
				params: { credentialId },
				body: {
					data: { apiKey: '{{ $secrets.myVault.myKey }}' }, // Changed from regular key to external secret
				},
			} as unknown as CredentialRequest.Update;
			const validateExternalSecretsPermissionsSpy = vi
				.spyOn(validation, 'validateExternalSecretsPermissions')
				.mockImplementation(originalValidateExternalSecretsPermissions);

			// Mock setup: existing credential has no external secret yet
			credentialsFinderService.findCredentialForUser.mockResolvedValue(existingCredential);
			decryptSpy.mockResolvedValue({ apiKey: 'regular-key' });

			await expect(credentialsController.updateCredentials(memberReq)).rejects.toThrow(
				'Lacking permissions to reference external secrets in credentials',
			);
			expect(validateExternalSecretsPermissionsSpy).toHaveBeenCalledWith({
				user: memberReq.user,
				projectId: existingCredential.shared[0].projectId,
				dataToSave: memberReq.body.data,
				decryptedExistingData: { apiKey: 'regular-key' },
			});
			expect(updateSpy).not.toHaveBeenCalled();
		});

		it('should emit "private-credential-toggled-to-private" when toggling static to private', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: { data: { apiKey: 'k' }, isResolvable: true },
			} as unknown as CredentialRequest.Update;

			const staticCredential = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: false,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(staticCredential);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(true));
			updateSpy.mockResolvedValue({ ...staticCredential, isResolvable: true });

			await credentialsController.updateCredentials(ownerReq);

			expect(emitSpy).toHaveBeenCalledWith('private-credential-toggled-to-private', {
				user: ownerReq.user,
				credentialType: staticCredential.type,
				credentialId: staticCredential.id,
			});
			const emittedEventNames = emitSpy.mock.calls.map((call) => call[0]);
			expect(emittedEventNames).not.toContain('private-credential-toggled-to-static');
		});

		it('should emit "private-credential-toggled-to-static" when toggling private to static', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: { data: { apiKey: 'k' }, isResolvable: false },
			} as unknown as CredentialRequest.Update;

			const privateCredential = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: true,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(privateCredential);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(false));
			updateSpy.mockResolvedValue({ ...privateCredential, isResolvable: false });

			await credentialsController.updateCredentials(ownerReq);

			expect(emitSpy).toHaveBeenCalledWith('private-credential-toggled-to-static', {
				user: ownerReq.user,
				credentialType: privateCredential.type,
				credentialId: privateCredential.id,
			});
			const emittedEventNames = emitSpy.mock.calls.map((call) => call[0]);
			expect(emittedEventNames).not.toContain('private-credential-toggled-to-private');
		});

		it('should delete user entries and emit "private-credential-connections-cleared" when a shared field changes on a private credential', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: { data: { clientId: 'new-client-id' }, isResolvable: true },
			} as unknown as CredentialRequest.Update;

			const privateCredential = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: true,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(privateCredential);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(true));
			updateSpy.mockResolvedValue({ ...privateCredential, isResolvable: true });
			const getChangedSharedFieldsSpy = vi
				.spyOn(credentialsService, 'getChangedSharedFields')
				.mockResolvedValue(['clientId']);

			await credentialsController.updateCredentials(ownerReq);

			expect(getChangedSharedFieldsSpy).toHaveBeenCalled();
			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.any(Object),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				{
					deleteUserEntries: true,
					user: ownerReq.user,
				},
			);
			expect(emitSpy).toHaveBeenCalledWith('private-credential-connections-cleared', {
				user: ownerReq.user,
				credentialType: privateCredential.type,
				credentialId: privateCredential.id,
			});
		});

		it('should not delete user entries when no shared field changed on a private credential', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: { data: { clientId: 'same' }, isResolvable: true },
			} as unknown as CredentialRequest.Update;

			const privateCredential = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: true,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(privateCredential);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(true));
			updateSpy.mockResolvedValue({ ...privateCredential, isResolvable: true });
			vi.spyOn(credentialsService, 'getChangedSharedFields').mockResolvedValue([]);

			await credentialsController.updateCredentials(ownerReq);

			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.any(Object),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				{
					deleteUserEntries: false,
					user: ownerReq.user,
				},
			);
			const emittedEventNames = emitSpy.mock.calls.map((call) => call[0]);
			expect(emittedEventNames).not.toContain('private-credential-connections-cleared');
		});

		it('should not check shared fields when toggling private to static (entries deleted by toggle)', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: { data: { clientId: 'new-client-id' }, isResolvable: false },
			} as unknown as CredentialRequest.Update;

			const privateCredential = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: true,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(privateCredential);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(false));
			updateSpy.mockResolvedValue({ ...privateCredential, isResolvable: false });
			const getChangedSharedFieldsSpy = vi.spyOn(credentialsService, 'getChangedSharedFields');

			await credentialsController.updateCredentials(ownerReq);

			expect(getChangedSharedFieldsSpy).not.toHaveBeenCalled();
			expect(updateSpy).toHaveBeenCalledWith(
				credentialId,
				expect.any(Object),
				{ kind: 'user', user: ownerReq.user },
				expect.any(Object),
				{
					deleteUserEntries: true,
					user: ownerReq.user,
				},
			);
		});

		it('should not emit toggle events when resolvable state is unchanged', async () => {
			const ownerReq = {
				user: { id: 'owner-id', role: GLOBAL_OWNER_ROLE },
				params: { credentialId },
				body: { data: { apiKey: 'k' }, isResolvable: true },
			} as unknown as CredentialRequest.Update;

			const privateCredential = mock<CredentialsEntity>({
				...existingCredential,
				isResolvable: true,
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(privateCredential);
			createEncryptedDataSpy.mockResolvedValue(getEncryptedCredential(true));
			updateSpy.mockResolvedValue({ ...privateCredential, isResolvable: true });

			await credentialsController.updateCredentials(ownerReq);

			const emittedEventNames = emitSpy.mock.calls.map((call) => call[0]);
			expect(emittedEventNames).not.toContain('private-credential-toggled-to-private');
			expect(emittedEventNames).not.toContain('private-credential-toggled-to-static');
		});
	});

	describe('deleteCredentials', () => {
		const credentialId = 'cred-del-1';

		it('should delete an accessible credential via CredentialsService', async () => {
			const privateCredential = mock<CredentialsEntity>({
				id: credentialId,
				type: 'gmailOAuth2',
				isResolvable: true,
			});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(privateCredential);
			const deleteSpy = vi.spyOn(credentialsService, 'delete').mockResolvedValue(true);

			const deleteReq = {
				user: { id: 'u1' },
				params: { credentialId },
			} as unknown as CredentialRequest.Delete;

			await credentialsController.deleteCredentials(deleteReq);

			expect(deleteSpy).toHaveBeenCalledWith(deleteReq.user, credentialId, {
				includeInstanceCredentials: true,
			});
		});
	});

	describe('disconnectOauthToken', () => {
		const credentialId = 'cred-oauth-1';

		it('clears the OAuth token for an accessible credential', async () => {
			const credential = mock<CredentialsEntity>({
				id: credentialId,
				type: 'gmailOAuth2',
				isManaged: false,
			});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(credential);
			vi.spyOn(credentialsService, 'isOAuthCredentialType').mockReturnValue(true);
			const clearSpy = vi
				.spyOn(credentialsService, 'clearOauthTokenData')
				.mockResolvedValue(undefined);

			const result = await credentialsController.disconnectOauthToken(req, res, credentialId);

			expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith(
				credentialId,
				req.user,
				['credential:update'],
			);
			expect(clearSpy).toHaveBeenCalledWith(credential, { kind: 'user', user: req.user });
			expect(result).toEqual({ success: true });
		});

		it('throws NotFoundError when the credential is not accessible', async () => {
			credentialsFinderService.findCredentialForUser.mockResolvedValue(null);
			const clearSpy = vi.spyOn(credentialsService, 'clearOauthTokenData');

			await expect(
				credentialsController.disconnectOauthToken(req, res, credentialId),
			).rejects.toThrowError(NotFoundError);
			expect(clearSpy).not.toHaveBeenCalled();
		});

		it('throws BadRequestError for managed credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: credentialId,
				type: 'gmailOAuth2',
				isManaged: true,
			});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(credential);
			const clearSpy = vi.spyOn(credentialsService, 'clearOauthTokenData');

			await expect(
				credentialsController.disconnectOauthToken(req, res, credentialId),
			).rejects.toThrowError(BadRequestError);
			expect(clearSpy).not.toHaveBeenCalled();
		});

		it('throws BadRequestError for non-OAuth credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: credentialId,
				type: 'httpBasicAuth',
				isManaged: false,
			});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(credential);
			vi.spyOn(credentialsService, 'isOAuthCredentialType').mockReturnValue(false);
			const clearSpy = vi.spyOn(credentialsService, 'clearOauthTokenData');

			await expect(
				credentialsController.disconnectOauthToken(req, res, credentialId),
			).rejects.toThrowError(BadRequestError);
			expect(clearSpy).not.toHaveBeenCalled();
		});
	});
});
