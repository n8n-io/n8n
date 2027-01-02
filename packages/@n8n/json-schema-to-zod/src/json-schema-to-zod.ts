import type { z } from 'zod';

import { parseSchema } from './parsers/parse-schema';
import type { JsonSchemaToZodOptions, JsonSchema } from './types';
import { inlineLocalRefs } from './utils/inline-local-refs';

export const jsonSchemaToZod = <T extends z.ZodType = z.ZodType>(
	schema: JsonSchema,
	options: JsonSchemaToZodOptions = {},
): T => {
	return parseSchema(inlineLocalRefs(schema), {
		path: [],
		seen: new Map(),
		...options,
	}) as T;
};
