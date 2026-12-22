import { z } from 'zod';

import { Z } from '../../zod-class';
import {
	customFieldAppliesToSchema,
	customFieldKeySchema,
	customFieldLabelSchema,
	customFieldOptionLabelSchema,
	customFieldTypeSchema,
} from './custom-field-definition.schema';

/** With `id`, the update renames the option. Without `id`, it adds the option at the end. */
export const customFieldOptionUpdateSchema = z.object({
	id: z.string().min(1).optional(),
	label: customFieldOptionLabelSchema,
});

/**
 * The server accepts `key` and `type` only when they are equal to the current
 * values, so that a client can send the full object. Options that are not in
 * `options` stay: use the option delete route to remove an option.
 */
export class UpdateCustomFieldDefinitionDto extends Z.class({
	key: customFieldKeySchema.optional(),
	type: customFieldTypeSchema.optional(),
	label: customFieldLabelSchema.optional(),
	required: z.boolean().optional(),
	appliesTo: customFieldAppliesToSchema.optional(),
	options: z.array(customFieldOptionUpdateSchema).optional(),
}) {}
