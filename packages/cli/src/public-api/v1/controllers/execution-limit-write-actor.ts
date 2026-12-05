import type { LimitWriteActor } from '@n8n/backend-module-execution-limits';
import { loginIdOf } from '@n8n/backend-services';

import type { PublicApiRequest } from '@/public-api/public-api-client';

// The module loads lazily, so its own helper cannot be imported here.
export function publicApiActor(req: PublicApiRequest): LimitWriteActor {
	return { userId: req.user.id, loginId: loginIdOf(req.ctx), publicApi: req.publicApiClient };
}
