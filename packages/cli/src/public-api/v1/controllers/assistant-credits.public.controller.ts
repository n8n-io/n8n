import { AssistantCreditsPublicDto } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Get,
	GlobalScope,
	PublicApiController,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ForbiddenError, ServiceUnavailableError } from '@n8n/errors';

@PublicApiController('/assistant')
export class AssistantCreditsPublicController {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	@Get('/credits')
	@ApiKeyScope('instanceAi:viewUsage')
	@GlobalScope('instanceAi:viewUsage')
	@ApiSummary('Get Assistant credits')
	@ApiDescription(
		'Return the Assistant credit quota and the number of credits used by this instance. This operation requires an enabled Assistant with metered credits.',
	)
	@ApiTags(['Insights'])
	@ApiResponse(200, AssistantCreditsPublicDto)
	@ApiErrorResponse(503)
	async getAssistantCredits(req: AuthenticatedRequest): Promise<AssistantCreditsPublicDto> {
		if (!this.moduleRegistry.isActive('instance-ai')) {
			throw new ForbiddenError('The Assistant module is disabled');
		}

		const { InstanceAiModelService, InstanceAiSettingsService } = await import(
			'@/modules/instance-ai/index.js'
		);
		if (!Container.get(InstanceAiSettingsService).isInstanceAiEnabled()) {
			throw new ForbiddenError('The Assistant is disabled');
		}

		const model = Container.get(InstanceAiModelService);
		if (!model.isProxyEnabled()) {
			throw new ForbiddenError('Assistant credits are not metered on this instance');
		}

		const { creditsQuota, creditsClaimed } = await model.getCredits(req.user).catch(() => {
			throw new ServiceUnavailableError('Could not retrieve Assistant credits');
		});
		if (creditsQuota < 0) {
			throw new ForbiddenError('Assistant credits are not metered on this instance');
		}

		return { creditsQuota, creditsClaimed };
	}
}
