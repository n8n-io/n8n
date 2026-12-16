import { KnowledgeCollectionsSettingsDto } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, GlobalScope, OnPubSubEvent, Put, RestController } from '@n8n/decorators';
import { ForbiddenError } from '@n8n/errors';
import type { Response } from 'express';

import { KnowledgeCollectionsSettingsService } from './knowledge-collections-settings.service';

@RestController('/knowledge/collections/settings')
export class KnowledgeCollectionsSettingsController {
	constructor(
		private readonly collectionsSettings: KnowledgeCollectionsSettingsService,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly publisher: Publisher,
		private readonly logger: Logger,
	) {}

	@Put('/')
	@GlobalScope('agent:manage')
	async updateSettings(
		_req: AuthenticatedRequest,
		_res: Response,
		@Body settings: KnowledgeCollectionsSettingsDto,
	): Promise<KnowledgeCollectionsSettingsDto> {
		if (this.collectionsSettings.isManagedByEnv) {
			throw new ForbiddenError('Collections are managed by environment variables');
		}
		await this.collectionsSettings.setEnabled(settings.enabled);
		await this.moduleRegistry.refreshModuleSettings('knowledge');
		try {
			await this.publisher.publishCommand({ command: 'reload-knowledge-collections-settings' });
		} catch (error) {
			this.logger.warn('Failed to notify other main processes of the collections setting', {
				error,
			});
		}
		return { enabled: await this.collectionsSettings.isEnabled() };
	}

	@OnPubSubEvent('reload-knowledge-collections-settings', { instanceType: 'main' })
	async reloadSettings(): Promise<void> {
		await this.moduleRegistry.refreshModuleSettings('knowledge');
	}
}
