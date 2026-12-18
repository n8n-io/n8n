import { z } from 'zod/v3';

export const convertValueBySchema = (value: unknown, schema: any): unknown => {
	if (!schema || !value) return value;

	if (typeof value === 'string') {
		if (schema instanceof z.ZodNumber) {
			return Number(value);
		} else if (schema instanceof z.ZodBoolean) {
			return value.toLowerCase() === 'true';
		} else if (schema instanceof z.ZodObject) {
			try {
				const parsed = JSON.parse(value);
				return convertValueBySchema(parsed, schema);
			} catch {
				return value;
			}
		}
	}

	if (schema instanceof z.ZodObject && typeof value === 'object' && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, val]) => {
				const fieldSchema = Object.hasOwn(schema.shape, key) ? schema.shape[key] : undefined;
				return [key, fieldSchema ? convertValueBySchema(val, fieldSchema) : val];
			}),
		);
	}

	return value;
};

export const convertObjectBySchema = (obj: any, schema: any): any => {
	return convertValueBySchema(obj, schema);
};
