import type { LimitWriteActor } from '@n8n/backend-module-execution-limits';
import { loginIdOf } from '@n8n/backend-services';

import type { PublicApiRequest } from '@/public-api/public-api-client';

export function publicApiActor(req: PublicApiRequest): LimitWriteActor {
	return { userId: req.user.id, loginId: loginIdOf(req.ctx), publicApi: req.publicApiClient };
}
