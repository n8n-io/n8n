import type { DtoParseParams } from '../zod-class';
import * as apiTypes from '../index';

type Dto = {
	safeParse(
		data: unknown,
		params?: DtoParseParams,
	): { error?: { issues: Array<{ message: string }> } };
};

const isDto = (value: unknown): value is Dto =>
	typeof value === 'function' && typeof (value as Partial<Dto>).safeParse === 'function';

const dtos = Object.entries(apiTypes as Record<string, unknown>).filter(
	(entry): entry is [string, Dto] => isDto(entry[1]),
);

/**
 * The request registries pass `abortEarly` to `safeParse` so that parsing stops at the first issue.
 * A DTO that overrides `safeParse` must pass the params on to its schema.
 */
describe('DTO safeParse', () => {
	it('checks the exported DTOs (an empty list would pass without checking anything)', () => {
		expect(dtos.length).toBeGreaterThan(0);
	});

	it.each(dtos)('%s passes the parse params to its schema', (_name, dto) => {
		const params: DtoParseParams = { error: () => 'params were passed on' };

		const result = dto.safeParse(Symbol('not a request body'), params);

		expect(result.error?.issues[0]?.message).toBe('params were passed on');
	});
});
