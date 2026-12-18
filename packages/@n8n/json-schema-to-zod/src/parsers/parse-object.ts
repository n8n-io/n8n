import * as z from 'zod';

import { parseAllOf } from './parse-all-of';
import { parseAnyOf } from './parse-any-of';
import { parseOneOf } from './parse-one-of';
import { parseSchema } from './parse-schema';
import type { JsonSchemaObject, Refs } from '../types';
import { its } from '../utils/its';

function parseObjectProperties(objectSchema: JsonSchemaObject & { type: 'object' }, refs: Refs) {
	if (!objectSchema.properties) {
		return undefined;
	}

	const propertyKeys = Object.keys(objectSchema.properties);
	if (propertyKeys.length === 0) {
		return z.object({});
	}

	const properties: Record<string, z.ZodType> = {};

	for (const key of propertyKeys) {
		const propJsonSchema = objectSchema.properties[key];

		const propZodSchema = parseSchema(propJsonSchema, {
			...refs,
			path: [...refs.path, 'properties', key],
		});

		const hasDefault = typeof propJsonSchema === 'object' && propJsonSchema.default !== undefined;

		const required = Array.isArray(objectSchema.required)
			? objectSchema.required.includes(key)
			: typeof propJsonSchema === 'object' && propJsonSchema.required === true;

		const isOptional = !hasDefault && !required;

		properties[key] = isOptional ? propZodSchema.optional() : propZodSchema;
	}

	return z.object(properties);
}

/**
 * An object with `additionalProperties: false`. The object can end up in an intersection, through
 * its own `anyOf`, `oneOf` or `allOf` or a parent `allOf`. A zod 4 intersection drops the
 * unknown-key issue of one side when the other side accepts the key, so this object reports
 * unknown keys as a custom issue. `meta` keeps `additionalProperties: false` in JSON Schema.
 */
const closedObject = (shape: Record<string, z.ZodType>) =>
	z
		.looseObject(shape)
		.superRefine((value, ctx) => {
			const unknownKeys = Object.keys(value).filter(
				(key) => !Object.prototype.hasOwnProperty.call(shape, key),
			);
			if (unknownKeys.length > 0) {
				ctx.addIssue({
					code: 'custom',
					message: `Unrecognized key(s) in object: ${unknownKeys.join(', ')}`,
				});
			}
		})
		.meta({ additionalProperties: false });

export function parseObject(
	objectSchema: JsonSchemaObject & { type: 'object' },
	refs: Refs,
): z.ZodType {
	const hasPatternProperties = Object.keys(objectSchema.patternProperties ?? {}).length > 0;

	const propertiesSchema: z.ZodObject<Record<string, z.ZodType>> | undefined =
		parseObjectProperties(objectSchema, refs);
	let zodSchema: z.ZodType | undefined = propertiesSchema;

	const additionalProperties =
		objectSchema.additionalProperties !== undefined
			? parseSchema(objectSchema.additionalProperties, {
					...refs,
					path: [...refs.path, 'additionalProperties'],
				})
			: undefined;

	if (objectSchema.patternProperties) {
		const parsedPatternProperties = Object.fromEntries(
			Object.entries(objectSchema.patternProperties).map(([key, value]) => {
				return [
					key,
					parseSchema(value, {
						...refs,
						path: [...refs.path, 'patternProperties', key],
					}),
				];
			}),
		);
		const patternPropertyValues = Object.values(parsedPatternProperties);

		if (propertiesSchema) {
			if (additionalProperties) {
				zodSchema = propertiesSchema.catchall(
					z.union([...patternPropertyValues, additionalProperties] as [z.ZodType, z.ZodType]),
				);
			} else if (Object.keys(parsedPatternProperties).length > 1) {
				zodSchema = propertiesSchema.catchall(
					z.union(patternPropertyValues as [z.ZodType, z.ZodType]),
				);
			} else {
				zodSchema = propertiesSchema.catchall(patternPropertyValues[0]);
			}
		} else {
			if (additionalProperties) {
				zodSchema = z.record(
					z.string(),
					z.union([...patternPropertyValues, additionalProperties] as [z.ZodType, z.ZodType]),
				);
			} else if (patternPropertyValues.length > 1) {
				zodSchema = z.record(z.string(), z.union(patternPropertyValues as [z.ZodType, z.ZodType]));
			} else {
				zodSchema = z.record(z.string(), patternPropertyValues[0]);
			}
		}

		const objectPropertyKeys = new Set(Object.keys(objectSchema.properties ?? {}));
		zodSchema = zodSchema.superRefine((input, ctx) => {
			// The record or object schema above has already checked that the input is an object.
			const value = input as Record<string, unknown>;
			for (const key in value) {
				let wasMatched = objectPropertyKeys.has(key);

				for (const patternPropertyKey in objectSchema.patternProperties) {
					const regex = new RegExp(patternPropertyKey);
					if (key.match(regex)) {
						wasMatched = true;
						const result = parsedPatternProperties[patternPropertyKey].safeParse(value[key]);
						if (!result.success) {
							ctx.addIssue({
								path: [key],
								code: 'custom',
								message: `Invalid input: Key matching regex /${key}/ must match schema`,
								params: {
									issues: result.error.issues,
								},
							});
						}
					}
				}

				if (!wasMatched && additionalProperties) {
					const result = additionalProperties.safeParse(value[key]);
					if (!result.success) {
						ctx.addIssue({
							path: [key],
							code: 'custom',
							message: 'Invalid input: must match catchall schema',
							params: {
								issues: result.error.issues,
							},
						});
					}
				}
			}
		});
	}

	// LangChain makes every nested zod 4 object strict in the JSON Schema for the model.
	// `meta` keeps an open object open there. `{}` is what zod 3 wrote for `true`.
	const open = objectSchema.additionalProperties;
	const keepOpen = (schema: z.ZodType) =>
		schema.meta({ additionalProperties: open === undefined || open === true ? {} : open });

	let output: z.ZodType;
	if (propertiesSchema) {
		if (hasPatternProperties) {
			// The catchall holds the pattern schemas, so the meta keeps its JSON Schema, not `{}`.
			const catchall = (zodSchema as z.ZodObject)._zod.def.catchall!;
			const { $schema, ...catchallJsonSchema } = z.toJSONSchema(catchall, {
				io: 'input',
				unrepresentable: 'any',
			});
			output = zodSchema!.meta({ additionalProperties: catchallJsonSchema });
		} else if (additionalProperties) {
			if (additionalProperties instanceof z.ZodNever) {
				output = closedObject(propertiesSchema.shape);
			} else {
				output = keepOpen(propertiesSchema.catchall(additionalProperties));
			}
		} else {
			output = zodSchema!;
		}
	} else {
		if (hasPatternProperties) {
			output = zodSchema!;
		} else if (additionalProperties) {
			output = z.record(z.string(), additionalProperties);
		} else {
			output = z.record(z.string(), z.any());
		}
	}

	if (its.an.anyOf(objectSchema)) {
		output = output.and(
			parseAnyOf(
				{
					...objectSchema,
					anyOf: objectSchema.anyOf.map((x) =>
						typeof x === 'object' &&
						!x.type &&
						(x.properties ?? x.additionalProperties ?? x.patternProperties)
							? { ...x, type: 'object' }
							: x,
					),
				},
				refs,
			),
		);
	}

	if (its.a.oneOf(objectSchema)) {
		output = output.and(
			parseOneOf(
				{
					...objectSchema,
					oneOf: objectSchema.oneOf.map((x) =>
						typeof x === 'object' &&
						!x.type &&
						(x.properties ?? x.additionalProperties ?? x.patternProperties)
							? { ...x, type: 'object' }
							: x,
					),
				},
				refs,
			),
		);
	}

	if (its.an.allOf(objectSchema)) {
		output = output.and(
			parseAllOf(
				{
					...objectSchema,
					allOf: objectSchema.allOf.map((x) =>
						typeof x === 'object' &&
						!x.type &&
						(x.properties ?? x.additionalProperties ?? x.patternProperties)
							? { ...x, type: 'object' }
							: x,
					),
				},
				refs,
			),
		);
	}

	return output;
}
