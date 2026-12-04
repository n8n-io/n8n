import { loginIdOf } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';

import type { LimitWriteActor } from './execution-limits.types';

/** The actor of a write through the editor's REST API. */
export function internalApiActor(req: AuthenticatedRequest): LimitWriteActor {
	return { userId: req.user.id, loginId: loginIdOf(req.ctx), publicApi: false };
}
