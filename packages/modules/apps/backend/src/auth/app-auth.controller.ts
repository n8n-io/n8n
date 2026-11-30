import { Get, Post, RootLevelController } from '@n8n/decorators';
import cookieParser from 'cookie-parser';
import type { Request, Response } from 'express';

import { AppAuthService } from './app-auth.service';
import { AppPreviewService } from '../preview/app-preview.service';
import { AppHostService } from '../serving/app-host.service';

const middlewares = [cookieParser()];
const routeOptions = { skipAuth: true, usesTemplates: true, ipRateLimit: true, middlewares };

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
		ipRateLimit: true,
		middlewares,
	})
	async showSignIn(req: Request, res: Response) {
		await this.auth.showSignIn(req, res, String(req.params.appId));
	}

	@Get('/_n8n/auth/:appId/login/start', routeOptions)
	async startExternalSignIn(req: Request, res: Response) {
		await this.auth.startExternal(req, res, String(req.params.appId));
	}

	@Post('/_n8n/auth/:appId/login/start', routeOptions)
	async startExternalPopupSignIn(req: Request, res: Response) {
		await this.auth.startExternal(req, res, String(req.params.appId));
	}

	@Get('/_n8n/auth/:appId/session/poll', routeOptions)
	async pollExternalSignIn(req: Request, res: Response) {
		await this.auth.pollExternal(req, res, String(req.params.appId));
	}

	@Get('/_n8n/auth/:appId/logout', routeOptions)
	async signOut(req: Request, res: Response) {
		await this.auth.signOut(req, res);
	}

	@Get('/_n8n/auth/:appId/callback', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: true,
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

	@Get('/_n8n/auth/:appId/session', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: true,
		middlewares,
	})
	async completeExternalSignIn(req: Request, res: Response) {
		await this.auth.completeExternal(req, res, String(req.params.appId));
	}

	@Get('/_n8n/preview', { skipAuth: true, usesTemplates: true, ipRateLimit: true, middlewares })
	async startPreview(req: Request, res: Response) {
		await this.preview.exchange(req, res);
	}
}
