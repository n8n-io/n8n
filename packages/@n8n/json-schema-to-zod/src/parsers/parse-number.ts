import { z } from 'zod';

import type { JsonSchemaObject } from '../types';
import { extendSchemaWithMessage } from '../utils/extend-schema';

/**
 * Accepts any whole number, as JSON Schema and zod 3 do. zod 4 `.int()` accepts only safe
 * integers, so a long ID such as a Discord snowflake fails. `meta` keeps `type: integer` in JSON Schema.
 */
const int = (zodSchema: z.ZodNumber, errorMessage?: string) =>
	zodSchema.refine(Number.isInteger, errorMessage ?? 'Expected integer').meta({ type: 'integer' });

/** The `multipleOf` remainder of zod 3, copied from zod 3.25.76. */
const floatSafeRemainder = (value: number, step: number): number => {
	const valueDecimals = (value.toString().split('.')[1] || '').length;
	const stepDecimals = (step.toString().split('.')[1] || '').length;
	const decimals = Math.max(valueDecimals, stepDecimals);
	const valueInt = Number.parseInt(value.toFixed(decimals).replace('.', ''));
	const stepInt = Number.parseInt(step.toFixed(decimals).replace('.', ''));
	return (valueInt % stepInt) / 10 ** decimals;
};

export const parseNumber = (jsonSchema: JsonSchemaObject & { type: 'number' | 'integer' }) => {
	let zodSchema = z.number();

	let isInteger = false;
	if (jsonSchema.type === 'integer') {
		isInteger = true;
		zodSchema = extendSchemaWithMessage(zodSchema, jsonSchema, 'type', (zs, _, errorMsg) =>
			int(zs, errorMsg),
		);
	} else if (jsonSchema.format === 'int64') {
		isInteger = true;
		zodSchema = extendSchemaWithMessage(zodSchema, jsonSchema, 'format', (zs, _, errorMsg) =>
			int(zs, errorMsg),
		);
	}

	zodSchema = extendSchemaWithMessage(
		zodSchema,
		jsonSchema,
		'multipleOf',
		(zs, multipleOf, errorMsg) => {
			if (multipleOf === 1) {
				if (isInteger) return zs;

				return int(zs, errorMsg);
			}

			return zs
				.refine(
					(value) => floatSafeRemainder(value, multipleOf) === 0,
					errorMsg ?? `Invalid number: must be a multiple of ${multipleOf}`,
				)
				.meta({ multipleOf });
		},
	);

	if (typeof jsonSchema.minimum === 'number') {
		if (jsonSchema.exclusiveMinimum === true) {
			zodSchema = extendSchemaWithMessage(
				zodSchema,
				jsonSchema,
				'minimum',
				(zs, minimum, errorMsg) => zs.gt(minimum, errorMsg),
			);
		} else {
			zodSchema = extendSchemaWithMessage(
				zodSchema,
				jsonSchema,
				'minimum',
				(zs, minimum, errorMsg) => zs.gte(minimum, errorMsg),
			);
		}
	} else if (typeof jsonSchema.exclusiveMinimum === 'number') {
		zodSchema = extendSchemaWithMessage(
			zodSchema,
			jsonSchema,
			'exclusiveMinimum',
			(zs, exclusiveMinimum, errorMsg) => zs.gt(exclusiveMinimum as number, errorMsg),
		);
	}

	if (typeof jsonSchema.maximum === 'number') {
		if (jsonSchema.exclusiveMaximum === true) {
			zodSchema = extendSchemaWithMessage(
				zodSchema,
				jsonSchema,
				'maximum',
				(zs, maximum, errorMsg) => zs.lt(maximum, errorMsg),
			);
		} else {
			zodSchema = extendSchemaWithMessage(
				zodSchema,
				jsonSchema,
				'maximum',
				(zs, maximum, errorMsg) => zs.lte(maximum, errorMsg),
			);
		}
	} else if (typeof jsonSchema.exclusiveMaximum === 'number') {
		zodSchema = extendSchemaWithMessage(
			zodSchema,
			jsonSchema,
			'exclusiveMaximum',
			(zs, exclusiveMaximum, errorMsg) => zs.lt(exclusiveMaximum as number, errorMsg),
		);
	}

	return zodSchema;
};
