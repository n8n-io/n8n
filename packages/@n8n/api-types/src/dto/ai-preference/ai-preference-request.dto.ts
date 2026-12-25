import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	aiPreferenceContentSchema,
	aiPreferenceScopeSchema,
} from '../../schemas/ai-preference.schema';
import { Z } from '../../zod-class';

/** Body for creation. The service checks `projectId` and `userId` against `scope`. */
export class AiPreferenceRequestDto extends Z.class({
	content: aiPreferenceContentSchema,
	scope: aiPreferenceScopeSchema,
	projectId: z.string().max(36).nullish(),
	userId: z.guid().nullish(),
}) {}

export class AiPreferenceUpdateRequestDto extends Z.class({
	...AiPreferenceRequestDto.schema.shape,
	/** The version the editor loaded. Omit only for an unconditional update. */
	expectedUpdatedAt: isoDateTime().optional(),
}) {}
