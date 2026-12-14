import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	aiPreferenceContentSchema,
	aiPreferenceScopeSchema,
} from '../../schemas/ai-preference.schema';
import { Z } from '../../zod-class';

/** The `save_user_preference` call that the card shows. The endpoint stores the card state under it. */
const cardTarget = {
	toolCallId: z.string().min(1).max(255),
};

export class AssistantPreferenceCardUndoRequestDto extends Z.class(cardTarget) {}

/**
 * The same fields as `InstanceAiPreferenceCardEditRequestDto`, without the run.
 * `scope` is absent when the edit changes only the text, so the row stays where it is.
 */
export class AssistantPreferenceCardEditRequestDto extends Z.class({
	...cardTarget,
	content: aiPreferenceContentSchema,
<<<<<<< HEAD
=======
	expectedUpdatedAt: isoDateTime().optional(),
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
	scope: aiPreferenceScopeSchema.optional(),
	projectId: z.string().max(36).nullish(),
	userId: z.guid().nullish(),
}) {}
