import { Get, RestController } from '@n8n/decorators';
import { OAuth2FlowProxy } from '@n8n/backend-services/auth';
import type { Response } from 'express';

import type { AuthlessRequest } from '@/requests';

const FORWARDED_PARAMS = ['code', 'state', 'error', 'error_description'] as const;

/**
 * The one redirect URI every trigger's browser sign-in registers at the provider. n8n cannot
 * register one URI per trigger, so this callback sends the browser on to the trigger that began
 * the flow. The target comes from the pending flow, never from the request.
 */
@RestController('/oauth2')
export class OAuthTriggerCallbackController {
	constructor(private readonly oauth2Flow: OAuth2FlowProxy) {}

	@Get('/trigger-callback', { skipAuth: true })
	async triggerCallback(req: AuthlessRequest, res: Response) {
		const query: Record<string, unknown> = req.query;
		const resourceUrl =
			typeof query.state === 'string'
				? await this.oauth2Flow.pendingFlowResourceUrl(query.state)
				: undefined;
		if (!resourceUrl) {
			res.status(400).type('text/plain').send('Unknown or expired sign-in. Start it again.');
			return;
		}

		const target = new URL(resourceUrl);
		for (const name of FORWARDED_PARAMS) {
			const value = query[name];
			if (typeof value === 'string') target.searchParams.set(name, value);
		}
		res.redirect(302, target.toString());
	}
}
