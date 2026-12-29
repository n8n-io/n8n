import { jsonParse } from 'n8n-workflow';
import { z } from 'zod';

import { isoDateTime } from '../../schemas/iso-date-time.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { CreateCustomFieldDefinitionDto } from './create-custom-field-definition.dto';
import {
	customFieldResourceTypeSchema,
	customFieldTypeSchema,
} from './custom-field-definition.schema';
import { customFieldValuesInputSchema } from './custom-field-values.schema';
import { customFieldsFilterSchema } from './custom-fields-filter.schema';
import { UpdateCustomFieldDefinitionDto } from './update-custom-field-definition.dto';

const customFieldOptionPublicSchema = z.object({
	id: z.string(),
	label: z.string(),
	position: z.number(),
});

export const customFieldDefinitionPublicSchema = z.object({
	id: z.string(),
	key: z.string(),
	label: z.string(),
	type: customFieldTypeSchema,
	required: z.boolean(),
	appliesTo: z.array(customFieldResourceTypeSchema),
	options: z
		.array(customFieldOptionPublicSchema)
		.meta({ description: 'Sorted by position. Always empty for the user type.' }),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});

export class CustomFieldDefinitionPublicDto extends Z.class(
	customFieldDefinitionPublicSchema.shape,
) {}

export class CustomFieldDefinitionListPublicDto extends Z.class({
	data: z.array(customFieldDefinitionPublicSchema),
	nextCursor: z.string().nullable(),
}) {}

export class ListCustomFieldsPublicQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

export class CreateCustomFieldPublicDto extends Z.class(
	CreateCustomFieldDefinitionDto.schema.shape,
	{
		strict: true,
	},
) {}

export class UpdateCustomFieldPublicDto extends Z.class(
	UpdateCustomFieldDefinitionDto.schema.shape,
	{
		strict: true,
	},
) {}

const customFieldOptionValuePublicSchema = z.object({ id: z.string(), label: z.string() });

/** The custom field values of a workflow or an agent. Keys without a value are not in the map. */
export const customFieldValuesPublicSchema = z
	.record(
		z.string(),
		z.discriminatedUnion('type', [
			z
				.object({ type: z.literal('single-select'), value: customFieldOptionValuePublicSchema })
				.meta({ id: 'CustomFieldSingleSelectValue' }),
			z
				.object({
					type: z.literal('multi-select'),
					value: z.array(customFieldOptionValuePublicSchema),
				})
				.meta({ id: 'CustomFieldMultiSelectValue' }),
			z
				.object({
					type: z.literal('user'),
					value: z.object({ id: z.string(), name: z.string(), email: z.string() }),
				})
				.meta({ id: 'CustomFieldUserValue' }),
		]),
	)
	.meta({
		description:
			'Custom field values, keyed by custom field key. Present only when custom fields are enabled.',
	});

/** The input schema has unions with transforms, so the spec shows it as an open object. */
export const customFieldValuesInputPublicSchema = customFieldValuesInputSchema.meta({
	type: 'object',
	additionalProperties: true,
	description:
		'Custom field values to set, keyed by custom field key. Keys that are not in the map stay unchanged. ' +
		'A value is an option or user ID, or an object with an option or user ID or an option label. ' +
		'A multi-select takes an array. `null` clears the value. ' +
		'The API validates this field even when custom fields are disabled. If disabled, it does not apply the values.',
	example: { department: { label: 'Finance' }, region: [{ label: 'EU' }] },
});

/** JSON-encoded map from custom field key to the value to match. All keys must match. */
export const customFieldsFilterQueryPublicSchema = z
	.string()
	.transform((value, ctx) => {
		if (!value) return undefined;
		const result = customFieldsFilterSchema.safeParse(
			jsonParse<unknown>(value, { fallbackValue: null }),
		);
		if (result.success) return result.data;
		ctx.addIssue({
			code: 'custom',
			message:
				'customFields must be a JSON object mapping field keys to strings or option ID objects',
			path: ['customFields'],
		});
		return z.NEVER;
	})
	.optional()
	.meta({
		description:
			'Filter by custom field values. A JSON object from custom field key to the value to match, ' +
			'for example `{"department":"Finance"}`. A value matches an option label (case-insensitive), ' +
			'an option ID in an object, or a user ID. All keys must match. ' +
			'The API validates this parameter even when custom fields are disabled. If disabled, it does not apply the filter.',
		example: '{"department":"Finance"}',
	});
