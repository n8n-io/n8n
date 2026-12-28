import { loginOf } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';

import type { LimitWriteActor } from './execution-limits.types';

export function internalApiActor(req: AuthenticatedRequest): LimitWriteActor {
	return { userId: req.user.id, loginId: loginOf(req.ctx).loginId, publicApi: false };
}
