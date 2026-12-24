import { AssistantSettingsPublicDto, UpdateAssistantSettingsPublicDto } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Get,
	GlobalScope,
	Patch,
	PublicApiController,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ServiceUnavailableError, UnprocessableRequestError } from '@n8n/errors';
import type { Response } from 'express';

@PublicApiController('/settings/assistant')
export class AssistantSettingsPublicController {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	@Get('/')
	@ApiKeyScope('instanceAi:manage')
	@GlobalScope('instanceAi:manage')
	@ApiSummary('Get Assistant settings')
	@ApiDescription(
		'Return the Assistant settings for this instance. The envManaged object identifies settings that environment variables control. Credential IDs refer to instance credentials. The response does not include credential data.',
	)
	@ApiTags(['SettingsAssistant'])
	@ApiResponse(200, AssistantSettingsPublicDto)
	@ApiErrorResponse(503)
	async getAssistantSettings(): Promise<AssistantSettingsPublicDto> {
		const service = await this.getService();
		return await service.getAdminSettings();
	}

	@Patch('/')
	@ApiKeyScope('instanceAi:manage')
	@GlobalScope('instanceAi:manage')
	@ApiSummary('Update Assistant settings')
	@ApiDescription(
		'Send only the settings to change. Use an instance credential ID to assign a credential or null to remove the assignment. If an environment variable or the deployment controls a setting, an attempt to change it returns 422 without saving any changes.',
	)
	@ApiTags(['SettingsAssistant'])
	@ApiResponse(200, AssistantSettingsPublicDto)
	@ApiErrorResponse(422)
	@ApiErrorResponse(503)
	async updateAssistantSettings(
		req: AuthenticatedRequest,
		_res: Response,
		@Body body: UpdateAssistantSettingsPublicDto,
	): Promise<AssistantSettingsPublicDto> {
		const service = await this.getService();
		// The editor treats the provider as a default until the connection is complete.
		// PATCH must also respect individual sandbox fields set by the environment.
		if (body.sandboxProvider !== undefined || body.n8nSandboxServiceUrl !== undefined) {
			const { sandbox } = (await service.getAdminSettings()).envManaged;
			if (body.sandboxProvider !== undefined && sandbox.provider) {
				throw new UnprocessableRequestError(
					'Cannot update environment-managed fields: sandboxProvider',
				);
			}
			if (body.n8nSandboxServiceUrl !== undefined && sandbox.serviceUrl) {
				throw new UnprocessableRequestError(
					'Cannot update environment-managed fields: n8nSandboxServiceUrl',
				);
			}
		}
		return await service.updateAdminSettings(body, req.user);
	}

	private async getService() {
		if (!this.moduleRegistry.isActive('instance-ai')) {
			throw new ServiceUnavailableError('The Assistant module is not enabled');
		}
		const { InstanceAiAdminSettingsService } = await import('@/modules/instance-ai/index.js');
		return Container.get(InstanceAiAdminSettingsService);
	}
}
