import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

// Keep in sync with `CUSTOM_FIELD_TYPES` and `CUSTOM_FIELD_RESOURCE_TYPES` in @n8n/api-types.
const customFieldTypeSchema = z.enum(['single-select', 'multi-select', 'user']);
const resourceTypeSchema = z.enum(['workflow', 'agent']);

/** Ids and enums only. The key, the label and the option labels stay on the instance. */
const definitionFacets = {
	user_id: z.string().describe('The person who acted'),
	custom_field_id: z.string().describe('Internal id of the custom field'),
	custom_field_type: customFieldTypeSchema.describe('The value type of the custom field'),
	applies_to: z
		.array(resourceTypeSchema)
		.describe('The resource types that the custom field applies to'),
	required: z.boolean().describe('True when each resource must have a value'),
	option_count: z
		.number()
		.int()
		.nonnegative()
		.describe('The number of options of the custom field'),
};

export const CUSTOM_FIELDS_TELEMETRY = defineTelemetryEvents({
	USER_CREATED_CUSTOM_FIELD: {
		name: 'User created custom field',
		description:
			'An admin created a custom field for workflows, agents or both through the admin API.',
		properties: z.object(definitionFacets),
	},
	USER_UPDATED_CUSTOM_FIELD: {
		name: 'User updated custom field',
		description:
			'An admin changed a custom field through the admin API: the label, the required flag, the resource types or the options. An option delete also reports, with `options` in `changed_fields`. An update that changes no field does not report. The facets describe the custom field after the change.',
		properties: z.object({
			...definitionFacets,
			changed_fields: z
				.array(z.enum(['label', 'required', 'applies_to', 'options']))
				.describe('The fields that changed'),
			options_added: z.number().int().nonnegative().describe('The number of options added'),
			options_renamed: z.number().int().nonnegative().describe('The number of options renamed'),
			options_deleted: z.number().int().nonnegative().describe('The number of options deleted'),
		}),
	},
	USER_DELETED_CUSTOM_FIELD: {
		name: 'User deleted custom field',
		description:
			'An admin deleted a custom field through the admin API. The delete also removes its options and all its values. The facets describe the custom field before the delete.',
		properties: z.object(definitionFacets),
	},
});
