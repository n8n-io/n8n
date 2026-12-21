import { z } from 'zod';

import { parseNumber } from '../src/parsers/parse-number';
import { parseString } from '../src/parsers/parse-string';

describe('toMatchZod tells different schemas apart', () => {
	it('fails for a different number bound', () => {
		expect(z.number().gt(2)).not.toMatchZod(z.number().lt(99));
	});

	it('fails for a different string pattern', () => {
		expect(z.string().regex(/^a$/)).not.toMatchZod(z.string().regex(/^b$/));
	});

	it('fails when the parsed multipleOf is replaced by a check that accepts everything', () => {
		expect(parseNumber({ type: 'number', multipleOf: 2 })).not.toMatchZod(
			z
				.number()
				.refine(() => true)
				.meta({ multipleOf: 2 }),
		);
	});

	it('fails for a different maxLength', () => {
		expect(parseString({ type: 'string', maxLength: 5 })).not.toMatchZod(
			parseString({ type: 'string', maxLength: 500 }),
		);
	});

	it('fails for different error messages', () => {
		expect(
			parseNumber({ type: 'number', minimum: 1, errorMessage: { minimum: 'too small' } }),
		).not.toMatchZod(z.number().gte(1, 'something else'));
	});

	it('fails for a different schema reused in the same place', () => {
		const text = z.string();
		const count = z.number();

		expect(z.tuple([text, count, text])).not.toMatchZod(z.tuple([text, count, count]));
	});

	it('passes for a reused schema against equal separate schemas', () => {
		const text = z.string();

		expect(z.tuple([text, text])).toMatchZod(z.tuple([z.string(), z.string()]));
	});
});
