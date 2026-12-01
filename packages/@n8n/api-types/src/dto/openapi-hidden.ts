import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

export const HIDDEN_FROM_SPEC = 'x-hidden-from-spec';

/** Keeps a field in the schema but out of the generated Public API spec. */
export function hiddenFromSpec(metadata: ZodOpenAPIMetadata): ZodOpenAPIMetadata {
	return { ...metadata, [HIDDEN_FROM_SPEC]: true };
}
