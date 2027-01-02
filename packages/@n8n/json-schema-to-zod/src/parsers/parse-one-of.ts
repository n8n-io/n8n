import { z } from 'zod';

import { parseSchema } from './parse-schema';
import type { JsonSchemaObject, JsonSchema, Refs } from '../types';

export const parseOneOf = (jsonSchema: JsonSchemaObject & { oneOf: JsonSchema[] }, refs: Refs) => {
	if (!jsonSchema.oneOf.length) {
		return z.any();
	}

	if (jsonSchema.oneOf.length === 1) {
		return parseSchema(jsonSchema.oneOf[0], {
			...refs,
			path: [...refs.path, 'oneOf', 0],
		});
	}

	return z.any().superRefine((x, ctx) => {
		const schemas = jsonSchema.oneOf.map((schema, i) =>
			parseSchema(schema, {
				...refs,
				path: [...refs.path, 'oneOf', i],
			}),
		);

		const errors = schemas
			.map((schema) => schema.safeParse(x).error?.issues)
			.filter((issues) => issues !== undefined);

		if (schemas.length - errors.length !== 1) {
			ctx.addIssue({
				code: 'invalid_union',
				errors,
				input: x,
				message: 'Invalid input: Should pass single schema',
			});
		}
	});
};
