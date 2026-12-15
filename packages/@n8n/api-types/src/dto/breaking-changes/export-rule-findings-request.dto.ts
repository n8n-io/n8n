import { z } from 'zod';

import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

/** The workflows that the rule detail page shows after search and filters, in the page's order. */
export class ExportRuleFindingsRequestDto extends Z.class({
	workflowIds: z.array(z.string().min(1)).max(ARRAY_MAX_LENGTH),
}) {}
