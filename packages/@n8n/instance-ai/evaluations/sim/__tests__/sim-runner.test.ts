import { setParameter } from '../sim-runner';

describe('setParameter', () => {
	it('sets a field inside a list, and a resource locator by its mode', () => {
		const parameters = {
			options: { fields: ['YOUR_API_KEY', 'name'] },
			channelId: { __rl: true, mode: 'list', value: '' },
		};

		expect(setParameter(parameters, 'options.fields.0', 'key-1', 'id')).toBe(true);
		expect(setParameter(parameters, 'channelId', 'C01', 'id')).toBe(true);

		expect(parameters.options.fields).toEqual(['key-1', 'name']);
		expect(parameters.channelId).toEqual({ __rl: true, mode: 'id', value: 'C01' });
	});

	it('reports a path the parameters do not have', () => {
		expect(setParameter({ options: 'none' }, 'options.fields.0', 'key-1', 'id')).toBe(false);
	});
});
