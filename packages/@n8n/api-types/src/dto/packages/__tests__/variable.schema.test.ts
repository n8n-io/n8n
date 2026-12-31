import { serializedVariableSchema } from '../variable.schema';

describe('serializedVariableSchema', () => {
	it('rejects unknown keys such as a DB id', () => {
		const variable = { id: 'var-1', name: 'API_URL', type: 'string', value: 'v' };

		expect(() => serializedVariableSchema.parse(variable)).toThrow();
	});

	it('rejects an empty name', () => {
		const variable = { name: '', type: 'string', value: 'v' };

		expect(() => serializedVariableSchema.parse(variable)).toThrow();
	});

	it('defaults a missing type, so a hand-written package need not declare it', () => {
		const variable = { name: 'API_URL', value: 'v' };

		expect(serializedVariableSchema.parse(variable)).toEqual({
			name: 'API_URL',
			type: 'string',
			value: 'v',
		});
	});
});
