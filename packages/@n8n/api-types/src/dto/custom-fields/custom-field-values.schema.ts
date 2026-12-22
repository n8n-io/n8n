import { z } from 'zod';

import { customFieldOptionLabelSchema } from './custom-field-definition.schema';
import type { CustomFieldValueRef, CustomFieldValuesInput } from '../../custom-fields';

/** An option or a user: an id, `{ id }`, or for an option a `{ label }` that is created when absent. */
const customFieldValueRefSchema = z
	.union([
		z.string().min(1),
		z.object({ id: z.string().min(1) }),
		z.object({ label: customFieldOptionLabelSchema }),
	])
	.transform((ref): CustomFieldValueRef => {
		if (typeof ref === 'string') return { id: ref };
		return 'id' in ref ? { id: ref.id } : { label: ref.label };
	});

/** `null` clears the key. A `multi-select` takes an array, and `[]` also clears it. */
const customFieldValueSchema = z.union([
	customFieldValueRefSchema,
	z.array(customFieldValueRefSchema),
	z.null(),
]);

/**
 * A partial map from custom field key to value. Keys that are not in the map stay unchanged.
 * A value can also be the `{ type, value }` entry of a workflow response, so that a client
 * can send a loaded workflow back, for example to duplicate it.
 */
export const customFieldValuesInputSchema: z.ZodType<CustomFieldValuesInput> = z.record(
	z.string(),
	z.union([
		customFieldValueSchema,
		z.object({ value: customFieldValueSchema }).transform((entry) => entry.value),
	]),
);
