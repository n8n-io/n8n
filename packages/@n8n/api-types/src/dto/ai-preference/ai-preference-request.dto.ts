import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	aiPreferenceContentSchema,
	aiPreferenceScopeSchema,
} from '../../schemas/ai-preference.schema';
import { Z } from '../../zod-class';

/** Body for create and update. The service checks `projectId` and `userId` against `scope`. */
export class AiPreferenceRequestDto extends Z.class({
	content: aiPreferenceContentSchema,
	scope: aiPreferenceScopeSchema,
	projectId: z.string().max(36).nullish(),
	userId: z.guid().nullish(),
}) {}
<<<<<<< HEAD
=======

export class AiPreferenceUpdateRequestDto extends Z.class({
	...AiPreferenceRequestDto.schema.shape,
	/** The version the editor loaded. Omit only for an unconditional update. */
	expectedUpdatedAt: isoDateTime().optional(),
}) {}
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
