import { z } from 'zod';

import {
	CUSTOM_FIELD_KEY_MAX_LENGTH,
	MAX_CUSTOM_FIELD_DEFINITIONS,
} from './custom-field-definition.schema';

export const customFieldsFilterSchema = z
	.record(
		z.string().min(1).max(CUSTOM_FIELD_KEY_MAX_LENGTH),
		z.union([z.string().min(1), z.strictObject({ id: z.string().min(1) })]),
	)
	.refine((fields) => Object.keys(fields).length <= MAX_CUSTOM_FIELD_DEFINITIONS);

export type CustomFieldsFilter = z.infer<typeof customFieldsFilterSchema>;
