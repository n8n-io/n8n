/**
 * Default maximum length for array schemas in requests and responses.
 *
 * Zod checks the length before it parses the elements, so an oversized array fails early instead of
 * producing one issue for each element. The value is far above real use. Set a lower, specific
 * maximum where the real size is known.
 */
export const ARRAY_MAX_LENGTH = 10_000;
