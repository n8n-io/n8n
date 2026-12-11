import { createIpRateLimit, Get, RootLevelController } from '@n8n/decorators';
import { Container } from '@n8n/di';
import cookieParser from 'cookie-parser';
import type { Request, Response } from 'express';

import { AppAuthService } from './app-auth.service';
import { AppsConfig } from '../apps.config';
import { AppPreviewService } from '../preview/app-preview.service';
import { AppHostService } from '../serving/app-host.service';

const middlewares = [cookieParser()];
const ipRateLimit = createIpRateLimit(Container.get(AppsConfig).rateLimitAuth, 60_000);

@RootLevelController('/', { surface: 'apps' })
export class AppAuthController {
	constructor(
		private readonly auth: AppAuthService,
		private readonly preview: AppPreviewService,
		private readonly hosts: AppHostService,
	) {}

	@Get('/_n8n/auth/:appId/login', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit,
		middlewares,
	})
	async startSignIn(req: Request, res: Response) {
		const app = await this.auth.requireApp(req, String(req.params.appId));
		const returnPath = typeof req.query.returnTo === 'string' ? req.query.returnTo : '/';
		await this.auth.begin(app, returnPath, res);
	}

	@Get('/_n8n/auth/:appId/callback', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit,
		middlewares,
	})
	async completeSignIn(req: Request, res: Response) {
		const appId = String(req.params.appId);
		if (this.hosts.previewNamespace(req)) {
			await this.preview.complete(req, res, appId);
		} else {
			await this.auth.complete(req, res, appId);
		}
	}

	@Get('/_n8n/preview', { skipAuth: true, usesTemplates: true, ipRateLimit, middlewares })
	async startPreview(req: Request, res: Response) {
		await this.preview.exchange(req, res);
	}
}
