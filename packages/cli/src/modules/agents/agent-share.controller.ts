import { CreateAgentShareDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	createIpRateLimit,
	Get,
	Post,
	ProjectScope,
	RestController,
	RootLevelController,
} from '@n8n/decorators';
import type { Request, Response } from 'express';

import { AGENT_SHARE_PATH, AgentShareService } from './agent-share.service';

/** Anyone who can run the agents of the project can share a block of a reply. */
@RestController('/projects/:projectId/agents/v2')
export class AgentShareController {
	constructor(private readonly shares: AgentShareService) {}

	@Post('/shares')
	@ProjectScope('agent:execute')
	async create(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Body payload: CreateAgentShareDto,
	) {
		return await this.shares.create(req.params.projectId, payload);
	}
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Response headers for a shared page. The page comes from a user, so it must not run script
// and must not reach the origin of n8n. `sandbox` without `allow-scripts` does both.
const HTML_CSP =
	"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:";

/**
 * The public link of a shared block. It is a root-level controller, so only mains serve it.
 */
@RootLevelController(`/${AGENT_SHARE_PATH}`)
export class AgentSharePublicController {
	constructor(private readonly shares: AgentShareService) {}

	// Public route: do not add a scope decorator. The reader is not an n8n user.
	// The unguessable id in the link is the access control.
	@Get('/:dataTableId/:shareId', {
		skipAuth: true,
		allowBots: true,
		ipRateLimit: createIpRateLimit(120, 5 * 60 * 1000),
	})
	async read(req: Request<{ dataTableId: string; shareId: string }>, res: Response) {
		const { dataTableId, shareId } = req.params;
		const share = UUID.test(shareId) ? await this.shares.find(dataTableId, shareId) : undefined;
		if (!share) {
			res.status(404).type('text/plain').send('Not found');
			return;
		}

		res.setHeader('X-Content-Type-Options', 'nosniff');
		res.setHeader('Referrer-Policy', 'no-referrer');
		res.setHeader('Cache-Control', 'no-store');
		if (share.kind === 'html') {
			res.setHeader('Content-Security-Policy', HTML_CSP);
			res.type('text/html; charset=utf-8').send(share.content);
		} else {
			// A text type that is not HTML cannot run script, whatever the content holds.
			res.type('application/json; charset=utf-8').send(share.content);
		}
	}
}
