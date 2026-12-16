import { z } from 'zod';

import { Z } from '../../zod-class';

export class KnowledgeCollectionsSettingsDto extends Z.class({
	enabled: z.boolean(),
}) {}
