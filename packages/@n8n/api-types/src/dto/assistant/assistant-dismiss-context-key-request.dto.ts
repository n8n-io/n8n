import { z } from 'zod';

import { Z } from '../../zod-class';

/** A chat offer that the user dismissed, to keep in the `dismissedContextKeys` of an Assistant agent thread. */
export class AssistantDismissContextKeyRequestDto extends Z.class({
	key: z.string().min(1).max(256),
}) {}
