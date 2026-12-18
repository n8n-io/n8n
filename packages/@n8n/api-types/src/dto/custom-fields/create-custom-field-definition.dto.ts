import { z } from 'zod';

import { Z } from '../../zod-class';
import {
	customFieldAppliesToSchema,
	customFieldKeySchema,
	customFieldLabelSchema,
	customFieldOptionLabelSchema,
	customFieldTypeSchema,
} from './custom-field-definition.schema';

/** `key` and `type` cannot change after the create. Only select types can have `options`. */
export class CreateCustomFieldDefinitionDto extends Z.class({
	key: customFieldKeySchema,
	label: customFieldLabelSchema,
	type: customFieldTypeSchema,
	required: z.boolean().default(false),
	appliesTo: customFieldAppliesToSchema,
	options: z.array(customFieldOptionLabelSchema).optional(),
}) {}
