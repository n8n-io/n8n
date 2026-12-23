import { z } from 'zod';

/** The value types of a custom field. Keep in sync with `customFieldTypes` in `@n8n/db`. */
export const CUSTOM_FIELD_TYPES = ['single-select', 'multi-select', 'user'] as const;

export const CUSTOM_FIELD_SELECT_TYPES = ['single-select', 'multi-select'] as const;

/**
 * The resource types that a custom field can apply to. Keep in sync with
 * `customFieldResourceTypes` in `@n8n/db`.
 */
export const CUSTOM_FIELD_RESOURCE_TYPES = ['workflow', 'agent'] as const;

export const MAX_CUSTOM_FIELD_DEFINITIONS = 50;

export const CUSTOM_FIELD_KEY_MAX_LENGTH = 64;
export const CUSTOM_FIELD_LABEL_MAX_LENGTH = 128;

export const CUSTOM_FIELD_KEY_REGEX = /^[a-z][a-z0-9_]*$/;

export const customFieldTypeSchema = z.enum(CUSTOM_FIELD_TYPES);

export const customFieldResourceTypeSchema = z.enum(CUSTOM_FIELD_RESOURCE_TYPES);

export const customFieldKeySchema = z
	.string()
	.max(CUSTOM_FIELD_KEY_MAX_LENGTH)
	.regex(
		CUSTOM_FIELD_KEY_REGEX,
		'Key must start with a lowercase letter and contain only lowercase letters, digits and underscores',
	);

export const customFieldLabelSchema = z.string().trim().min(1).max(CUSTOM_FIELD_LABEL_MAX_LENGTH);

export const customFieldOptionLabelSchema = z
	.string()
	.trim()
	.min(1)
	.max(CUSTOM_FIELD_LABEL_MAX_LENGTH);

export const customFieldAppliesToSchema = z
	.array(customFieldResourceTypeSchema)
	.min(1, 'A custom field must apply to at least one resource type');
