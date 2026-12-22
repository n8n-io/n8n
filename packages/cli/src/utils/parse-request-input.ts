import type { DtoParseParams } from '@n8n/api-types';
import type { z } from 'zod';

/** A DTO class. Its own `safeParse` can add refinements or normalize the input. */
interface RequestDto {
	safeParse(data: unknown, params?: DtoParseParams): z.ZodSafeParseResult<unknown>;
}

/**
 * `abortEarly` is an internal zod 4 option (zod sets it for `schema.validate()`), so it is not in
 * the public `ParseContext` type. The tests fail if a zod upgrade stops supporting it.
 */
const STOP_AT_FIRST_ISSUE = { abortEarly: true } as DtoParseParams;

/**
 * Parses request input with the DTO's own `safeParse` and stops at the first issue.
 *
 * The 400 response uses only the first issue. Without `abortEarly`, zod parses every element of an
 * invalid array and creates one issue for each, so a large invalid body costs a lot of time and
 * memory. A DTO that overrides `safeParse` must pass `params` on, or it parses the whole input.
 */
export function parseRequestInput(dto: RequestDto, input: unknown) {
	return dto.safeParse(input, STOP_AT_FIRST_ISSUE);
}
