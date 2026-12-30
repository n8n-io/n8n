import { z } from 'zod';

import { Z } from '../../zod-class';

/** The workflows that the rule detail page shows after search and filters, in the page's order. */
export class ExportRuleFindingsRequestDto extends Z.class({
	workflowIds: z.array(z.string().min(1)),
}) {}
