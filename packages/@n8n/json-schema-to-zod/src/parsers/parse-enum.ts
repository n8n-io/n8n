import { z } from 'zod';

import type { JsonSchemaObject, Serializable } from '../types';
import { jsonValue } from '../utils/json-value';

const isPrimitive = (value: Serializable): value is string | number | boolean =>
	value !== null && typeof value !== 'object';

export const parseEnum = (jsonSchema: JsonSchemaObject & { enum: Serializable[] }) => {
	if (jsonSchema.enum.length === 0) {
		return z.never();
	}

	if (jsonSchema.enum.length === 1) {
		// union does not work when there is only one element
		return jsonValue(jsonSchema.enum[0]);
	}

	if (jsonSchema.enum.every((x) => typeof x === 'string')) {
		return z.enum(jsonSchema.enum as [string]);
	}

	if (jsonSchema.enum.every((x) => x === null || isPrimitive(x))) {
		const values = jsonSchema.enum.filter(isPrimitive);
		if (values.length === 0) {
			return z.null();
		}
		const literal = z.literal(values);
		return values.length < jsonSchema.enum.length ? literal.nullable() : literal;
	}

	return z.union(jsonSchema.enum.map((value) => jsonValue(value)) as [z.ZodType, z.ZodType]);
};
