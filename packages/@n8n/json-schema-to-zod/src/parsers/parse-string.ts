import { z } from 'zod';

import type { JsonSchemaObject } from '../types';
import { extendSchemaWithMessage } from '../utils/extend-schema';

type StringSchema = z.ZodString | z.ZodStringFormat;

const isUrl = (value: string) => URL.canParse(value);

const isIp = (value: string) =>
	z.ipv4().safeParse(value).success || z.ipv6().safeParse(value).success;

const isBase64 = (value: string) => z.base64().safeParse(value).success;

/** The string schema for a JSON Schema `format`, so that JSON Schema output keeps the format. */
const formatSchema = (format: string | undefined, error: string | undefined): StringSchema => {
	switch (format) {
		case 'email':
			return z.email(error);
		case 'ip':
			return z.string().refine(isIp, error ?? 'Invalid ip');
		case 'ipv4':
			return z.ipv4(error);
		case 'ipv6':
			return z.ipv6(error);
		case 'uri':
			// z.url() trims and normalizes the value. This check keeps the value as it is, like zod 3.
			return z
				.string()
				.refine(isUrl, error ?? 'Invalid url')
				.meta({ format: 'uri' });
		case 'uuid':
			// z.uuid() accepts only RFC 9562 versions and variants. z.guid() accepts any 8-4-4-4-12 hex string.
			return z.guid(error);
		case 'date-time':
			return z.iso.datetime({ offset: true, error });
		case 'time':
			return z.iso.time(error);
		case 'date':
			return z.iso.date(error);
		case 'binary':
			return z.base64(error);
		case 'duration':
			return z.iso.duration(error);
		default:
			return z.string();
	}
};

export const parseString = (jsonSchema: JsonSchemaObject & { type: 'string' }) => {
	let zodSchema = formatSchema(jsonSchema.format, jsonSchema.errorMessage?.format);

	zodSchema = extendSchemaWithMessage(
		zodSchema,
		jsonSchema,
		'contentEncoding',
		(zs, _, errorMsg) =>
			jsonSchema.format === undefined
				? z.base64(errorMsg)
				: zs.refine(isBase64, errorMsg ?? 'Invalid base64'),
	);
	zodSchema = extendSchemaWithMessage(zodSchema, jsonSchema, 'pattern', (zs, pattern, errorMsg) =>
		zs.regex(new RegExp(pattern), errorMsg),
	);
	zodSchema = extendSchemaWithMessage(
		zodSchema,
		jsonSchema,
		'minLength',
		(zs, minLength, errorMsg) => zs.min(minLength, errorMsg),
	);
	zodSchema = extendSchemaWithMessage(
		zodSchema,
		jsonSchema,
		'maxLength',
		(zs, maxLength, errorMsg) => zs.max(maxLength, errorMsg),
	);

	return zodSchema;
};
