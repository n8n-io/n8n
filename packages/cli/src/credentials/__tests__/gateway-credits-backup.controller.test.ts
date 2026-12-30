import type { CredentialsFinderService } from '@n8n/backend-services';
import type { AuthenticatedRequest, CredentialsEntity } from '@n8n/db';
import { ControllerRegistryMetadata, type Controller } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { CredentialsHelper } from '@/credentials-helper';
import { getBase } from '@/workflow-execute-additional-data';

import { GatewayCreditsBackupController } from '../gateway-credits-backup.controller';

vi.mock('@/workflow-execute-additional-data', () => ({ getBase: vi.fn() }));

describe('GatewayCreditsBackupController', () => {
	const finder = mock<CredentialsFinderService>();
	const helper = mock<CredentialsHelper>();
	const controller = new GatewayCreditsBackupController(finder, helper);
	const req = mock<AuthenticatedRequest>();

	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(getBase).mockResolvedValue(mock<IWorkflowExecuteAdditionalData>());
	});

	it('requires read access to the credential', () => {
		const route = Container.get(ControllerRegistryMetadata)
			.getControllerMetadata(GatewayCreditsBackupController as Controller)
			.routes.get('getAvailability');

		expect(route?.accessScope).toEqual({ scope: 'credential:read', globalOnly: false });
		expect(route?.skipAuth).not.toBe(true);
	});

	it('returns only the reason, not the credential data', async () => {
		finder.findCredentialForUser.mockResolvedValue(
			mock<CredentialsEntity>({ id: 'cred-1', name: 'My key', type: 'openAiApi' }),
		);
		helper.getDecrypted.mockResolvedValue({ apiKey: 'sk-own', url: 'http://localhost:11434/v1' });
		helper.getGatewayCreditsBackupUnavailableReason.mockResolvedValue('customUrl');

		await expect(controller.getAvailability(req, undefined, 'cred-1')).resolves.toEqual({
			unavailableReason: 'customUrl',
		});
	});

	it('does not decrypt a credential that the user cannot read', async () => {
		finder.findCredentialForUser.mockResolvedValue(null);

		await expect(controller.getAvailability(req, undefined, 'cred-1')).rejects.toThrow('not found');
		expect(helper.getDecrypted).not.toHaveBeenCalled();
	});
});
