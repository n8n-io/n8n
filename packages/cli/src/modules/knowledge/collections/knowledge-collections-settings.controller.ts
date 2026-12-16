import { KnowledgeCollectionsSettingsDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, GlobalScope, Put, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { KnowledgeCollectionsSettingsService } from './knowledge-collections-settings.service';

@RestController('/knowledge/collections/settings')
export class KnowledgeCollectionsSettingsController {
	constructor(private readonly collectionsSettings: KnowledgeCollectionsSettingsService) {}

	@Put('/')
	@GlobalScope('agent:manage')
	async updateSettings(
		_req: AuthenticatedRequest,
		_res: Response,
		@Body settings: KnowledgeCollectionsSettingsDto,
	): Promise<KnowledgeCollectionsSettingsDto> {
		await this.collectionsSettings.setEnabled(settings.enabled);
		return { enabled: await this.collectionsSettings.isEnabled() };
	}
}
