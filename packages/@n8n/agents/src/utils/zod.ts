import { isZodSchema as isZod3Or4Schema } from '@n8n/ai-utilities/json-schema';

import type { AnyZodSchema } from '../types/sdk/tool';

export { zodToJsonSchema } from '@n8n/ai-utilities/json-schema';

/** Narrows to a zod 3 or a zod 4 schema. Both have `safeParse`. */
export function isZodSchema(schema: unknown): schema is AnyZodSchema {
	return isZod3Or4Schema(schema);
}
