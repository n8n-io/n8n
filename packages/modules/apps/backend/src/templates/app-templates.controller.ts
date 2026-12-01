import { InstallAppTemplateDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, Post, ProjectScope, RestController } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';

import { AppsConfig } from '../apps.config';
import { AppTemplateInstallService } from './app-template-install.service';

type TemplateRequest = AuthenticatedRequest<{ projectId: string; templateId: string }>;

@RestController('/projects/:projectId/app-templates')
export class AppTemplatesController {
	constructor(
		private readonly installer: AppTemplateInstallService,
		private readonly config: AppsConfig,
	) {}

	// Only a user who can create apps in the project can see or use the templates.
	@Get('/')
	@ProjectScope('app:create')
	list() {
		this.assertEnabled();
		const data = this.installer.list();
		return { data, count: data.length };
	}

	@Post('/:templateId/install')
	@ProjectScope('app:create')
	async install(req: TemplateRequest, _res: Response, @Body dto: InstallAppTemplateDto) {
		this.assertEnabled();
		return await this.installer.install(req.user, req.params.projectId, req.params.templateId, dto);
	}

	/** The feature flag hides the routes, so a disabled instance answers as if they do not exist. */
	private assertEnabled() {
		if (!this.config.templatesEnabled) throw new NotFoundError('Not found');
	}
}
