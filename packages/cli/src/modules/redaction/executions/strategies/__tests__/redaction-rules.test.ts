import {
	buildMatchers,
	collectValues,
	compileRules,
	redactJson,
	REDACTED,
} from '../redaction-rules';

describe('redaction-rules', () => {
	it('hides marked fields, their copies and pattern matches, and keeps keys', () => {
		const address = 'Novalisstraße 10, 10115 Berlin, Germany';
		const { fieldNames, pattern } = compileRules([
			{ kind: 'fieldName', value: 'Location' },
			{ kind: 'fieldName', value: 'code' },
			{ kind: 'pattern', value: 'DE\\d{2}(\\s?\\d{4}){4}\\s?\\d{2}' },
		]);
		const json = {
			location: address,
			code: 'abc',
			note: `Ship to ${address} with code abc`,
			nested: [{ account: 'IBAN DE89 3704 0044 0532 0130 00.' }],
			city: 'Berlin',
		};

		const values = new Set<string>();
		collectValues(json, fieldNames, values);
		redactJson(json, fieldNames, buildMatchers(values, pattern));

		expect(json).toEqual({
			location: REDACTED,
			code: REDACTED,
			note: `Ship to ${REDACTED} with code abc`,
			nested: [{ account: `IBAN ${REDACTED}.` }],
			city: 'Berlin',
		});
	});
});
