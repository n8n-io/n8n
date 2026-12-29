import { z } from 'zod';

import type { JsonSchemaObject } from '../types';
import { extendSchemaWithMessage } from '../utils/extend-schema';
import { dateTimeRegex, durationRegex, ipv6Regex } from '../utils/zod3-formats';

const isUrl = (value: string) => URL.canParse(value);

const isIp = (value: string) => z.ipv4().safeParse(value).success || ipv6Regex.test(value);

/** A zod 3 format check. `meta` keeps the format in JSON Schema. */
const zod3Format = (format: string, isValid: (value: string) => boolean, error?: string) =>
	z
		.string()
		.refine(isValid, error ?? `Invalid ${format}`)
		.meta({ format });

const passes =
	(schema: z.ZodType) =>
	(value: string): boolean =>
		schema.safeParse(value).success;

const isBase64 = passes(z.base64());

const base64 = (zodSchema: z.ZodString, error?: string): z.ZodString =>
	zodSchema.refine(isBase64, error ?? 'Invalid base64').meta({ contentEncoding: 'base64' });

/** The string schema for a JSON Schema `format`, so that JSON Schema output keeps the format. */
const formatSchema = (format: string | undefined, error: string | undefined): z.ZodString => {
	switch (format) {
		case 'email':
			return zod3Format('email', passes(z.email()), error);
		case 'ip':
			return z.string().refine(isIp, error ?? 'Invalid ip');
		case 'ipv4':
			return zod3Format('ipv4', passes(z.ipv4()), error ?? 'Invalid ip');
		case 'ipv6':
			return zod3Format('ipv6', (value) => ipv6Regex.test(value), error);
		case 'uri':
			// z.url() trims and normalizes the value. This check keeps the value as it is, like zod 3.
			return z
				.string()
				.refine(isUrl, error ?? 'Invalid url')
				.meta({ format: 'uri' });
		case 'uuid':
			// z.uuid() accepts only RFC 9562 versions and variants. z.guid() accepts any 8-4-4-4-12 hex string.
			return zod3Format('uuid', passes(z.guid()), error);
		case 'date-time':
			return zod3Format('date-time', (value) => dateTimeRegex.test(value), error);
		case 'time':
			return zod3Format('time', passes(z.iso.time()), error);
		case 'date':
			return zod3Format('date', passes(z.iso.date()), error);
		case 'binary':
			return base64(z.string(), error);
		case 'duration':
			return zod3Format('duration', (value) => durationRegex.test(value), error);
		default:
			return z.string();
	}
};

export const parseString = (jsonSchema: JsonSchemaObject & { type: 'string' }) => {
	let zodSchema = formatSchema(jsonSchema.format, jsonSchema.errorMessage?.format);

	zodSchema = extendSchemaWithMessage(zodSchema, jsonSchema, 'contentEncoding', (zs, _, errorMsg) =>
		base64(zs, errorMsg),
	);
	zodSchema = extendSchemaWithMessage(zodSchema, jsonSchema, 'pattern', (zs, pattern, errorMsg) =>
		zs.regex(new RegExp(pattern), errorMsg),
	);
	zodSchema = extendSchemaWithMessage(
		zodSchema,
		jsonSchema,
		'minLength',
		// zod 4 counts code points. zod 3 counted UTF-16 code units, like `String.length`.
		(zs, minLength, errorMsg) =>
			zs
				.refine(
					(value) => value.length >= minLength,
					errorMsg ?? `Too short: expected string to have >=${minLength} characters`,
				)
				.meta({ minLength }),
	);
	zodSchema = extendSchemaWithMessage(
		zodSchema,
		jsonSchema,
		'maxLength',
		(zs, maxLength, errorMsg) =>
			zs
				.refine(
					(value) => value.length <= maxLength,
					errorMsg ?? `Too big: expected string to have <=${maxLength} characters`,
				)
				.meta({ maxLength }),
	);

	return zodSchema;
};
