import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { Project, User, UserRepository } from '@n8n/db';
import { ForbiddenError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { CredentialTypes } from '@/credential-types';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { CredentialsOverwrites } from '@/credentials-overwrites';

import { CloudBrowserCredentialService } from '../cloud-browser-credential.service';

describe('CloudBrowserCredentialService', () => {
	const payload = { name: 'Acme API', type: 'httpHeaderAuth', data: { value: 'secret-value' } };
	const userRepository = mock<UserRepository>();
	const credentialsService = mock<CredentialsService>();
	const credentialsOverwrites = mock<CredentialsOverwrites>();
	const credentialTypes = mock<CredentialTypes>();
	const eventService = mock<EventService>();
	const logger = mock<Logger>();
	const service = new CloudBrowserCredentialService(
		userRepository,
		credentialsService,
		credentialsOverwrites,
		credentialTypes,
		eventService,
		logger,
	);
	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => {
		vi.clearAllMocks();
		userRepository.findByIdWithRole.mockResolvedValue(user);
		credentialTypes.getProperties.mockReturnValue([
			{ displayName: 'Name', name: 'name', type: 'string', default: '' },
			{ displayName: 'Value', name: 'value', type: 'string', default: '' },
		]);
		credentialsService.createUnmanagedCredential.mockResolvedValue(
			mock<Awaited<ReturnType<CredentialsService['createUnmanagedCredential']>>>({
				id: 'cred-1',
				name: 'Acme API',
				type: 'httpHeaderAuth',
				description: '',
				isResolvable: false,
			}),
		);
		credentialsService.findCredentialOwningProject.mockResolvedValue(
			mock<Project>({ id: 'team-project-1', type: 'team' }),
		);
	});

	it('saves the credential as the user, in the project', async () => {
		const result = await service.create('user-1', 'team-project-1', payload);

		expect(result).toEqual({ credentialId: 'cred-1' });
		expect(userRepository.findByIdWithRole).toHaveBeenCalledWith('user-1');
		expect(credentialsService.createUnmanagedCredential).toHaveBeenCalledWith(
			{ ...payload, projectId: 'team-project-1' },
			user,
		);
	});

	it('saves an object or a list in a json field as JSON text, and leaves other fields as they are', async () => {
		credentialTypes.getProperties.mockReturnValue([
			{ displayName: 'Template', name: 'template', type: 'json', default: '' },
			{ displayName: 'Placeholders', name: 'placeholderDefs', type: 'json', default: '' },
			{ displayName: 'Placeholder Values', name: 'placeholderValues', type: 'json', default: '' },
			{ displayName: 'Test URL', name: 'testUrl', type: 'string', default: '' },
			{ displayName: 'Options', name: 'options', type: 'collection', default: {}, options: [] },
		]);
		const template = '{"headers":{"Authorization":"Bearer {{apiKey}}"}}';

		await service.create('user-1', 'team-project-1', {
			name: 'Acme API',
			type: 'httpTemplatedCustomAuth',
			data: {
				template,
				placeholderDefs: [{ name: 'apiKey', type: 'password' }],
				placeholderValues: { apiKey: 'secret-value' },
				testUrl: 'https://api.acme.test/me',
				options: { timeout: 5 },
			},
		});

		expect(credentialsService.createUnmanagedCredential).toHaveBeenCalledWith(
			expect.objectContaining({
				data: {
					template,
					placeholderDefs: '[{"name":"apiKey","type":"password"}]',
					placeholderValues: '{"apiKey":"secret-value"}',
					testUrl: 'https://api.acme.test/me',
					options: { timeout: 5 },
				},
			}),
			user,
		);
		expect(credentialTypes.getProperties).toHaveBeenCalledWith('httpTemplatedCustomAuth');
	});

	it('records the credential in the audit log under the user', async () => {
		credentialsOverwrites.supportsManagedAuth.mockReturnValue(true);
		credentialsOverwrites.usesManagedAuth.mockReturnValue(false);
		credentialsOverwrites.getManagedAppVersion.mockReturnValue(2);

		await service.create('user-1', 'team-project-1', payload);

		expect(credentialsService.findCredentialOwningProject).toHaveBeenCalledWith('cred-1');
		expect(eventService.emit).toHaveBeenCalledWith('credentials-created', {
			user,
			credentialType: 'httpHeaderAuth',
			credentialId: 'cred-1',
			credentialName: 'Acme API',
			credentialDescriptionLength: 0,
			publicApi: false,
			projectId: 'team-project-1',
			projectType: 'team',
			isDynamic: false,
			usesExternalSecrets: false,
			jweEnabled: false,
			supportsManagedAuth: true,
			usesManagedAuth: false,
			managedAppVersion: 2,
		});
		expect(credentialsOverwrites.usesManagedAuth).toHaveBeenCalledWith(
			'httpHeaderAuth',
			payload.data,
		);
	});

	it('reports the saved credential, and logs a warning, when its project cannot be read', async () => {
		credentialsService.findCredentialOwningProject.mockRejectedValue(new Error('db down'));

		const result = await service.create('user-1', 'team-project-1', payload);

		expect(result).toEqual({ credentialId: 'cred-1' });
		expect(eventService.emit).toHaveBeenCalledWith(
			'credentials-created',
			expect.objectContaining({ credentialId: 'cred-1', projectId: undefined }),
		);
		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to read the project of a cloud browser credential',
			{ credentialId: 'cred-1', errorName: 'Error' },
		);
	});

	it('saves nothing and records nothing when the user does not exist', async () => {
		userRepository.findByIdWithRole.mockResolvedValue(null);

		await expect(service.create('user-1', 'team-project-1', payload)).rejects.toThrow(
			'The user of the cloud browser session was not found',
		);
		expect(credentialsService.createUnmanagedCredential).not.toHaveBeenCalled();
		expect(eventService.emit).not.toHaveBeenCalled();
	});

	it('records nothing when the user may not create credentials in the project', async () => {
		credentialsService.createUnmanagedCredential.mockRejectedValue(new ForbiddenError());

		await expect(service.create('user-1', 'team-project-1', payload)).rejects.toThrow(
			ForbiddenError,
		);
		expect(eventService.emit).not.toHaveBeenCalled();
	});
});
