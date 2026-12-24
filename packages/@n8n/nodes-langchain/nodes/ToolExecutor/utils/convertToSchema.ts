import { zodKind } from '@utils/schemaParsing';

export const convertValueBySchema = (value: unknown, schema: any): unknown => {
	if (!schema || !value) return value;
	const kind = zodKind(schema);

	if (typeof value === 'string') {
		if (kind === 'number') {
			return Number(value);
		} else if (kind === 'boolean') {
			return value.toLowerCase() === 'true';
		} else if (kind === 'object') {
			try {
				const parsed = JSON.parse(value);
				return convertValueBySchema(parsed, schema);
			} catch {
				return value;
			}
		}
	}

	if (kind === 'object' && typeof value === 'object' && value !== null) {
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
