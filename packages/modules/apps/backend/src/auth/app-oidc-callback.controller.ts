import { Get, RestController } from '@n8n/decorators';
import type { Request, Response } from 'express';

import { AppOidcLoginService } from './app-oidc-login.service';

/** The redirect URL on the n8n host that every app with an OIDC provider shares. */
@RestController('/apps/oidc')
export class AppOidcCallbackController {
	constructor(private readonly oidc: AppOidcLoginService) {}

	@Get('/callback', { skipAuth: true, usesTemplates: true, ipRateLimit: true })
	async completeSignIn(req: Request, res: Response) {
		await this.oidc.handleProviderCallback(req, res);
	}
}
