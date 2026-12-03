import { collectRefs, parseTemplate, renderPath, renderString, renderValue } from '../template';

const ctx = {
	input: { owner: 'n8n-io', repo: 'n8n', count: 5, empty: '', nested: { a: 'b' } },
	auth: { token: 'secret' },
};

describe('parseTemplate', () => {
	it('splits text and references', () => {
		expect(parseTemplate('/repos/{{input.owner}}/x')).toEqual([
			{ kind: 'text', value: '/repos/' },
			{ kind: 'ref', root: 'input', path: ['owner'] },
			{ kind: 'text', value: '/x' },
		]);
	});

	it('rejects unknown roots', () => {
		expect(() => parseTemplate('{{env.HOME}}')).toThrow('Invalid template reference');
	});

	it('rejects references without a path', () => {
		expect(() => parseTemplate('{{input}}')).toThrow('Invalid template reference');
	});
});

describe('renderString', () => {
	it('keeps the type of a single reference', () => {
		expect(renderString('{{input.count}}', ctx)).toBe(5);
	});

	it('interpolates mixed templates', () => {
		expect(renderString('Bearer {{auth.token}}', ctx)).toBe('Bearer secret');
	});

	it('resolves nested paths', () => {
		expect(renderString('{{input.nested.a}}', ctx)).toBe('b');
	});

	it('returns undefined for missing single references', () => {
		expect(renderString('{{input.missing}}', ctx)).toBeUndefined();
	});
});

describe('renderValue', () => {
	it('drops keys with empty values', () => {
		expect(
			renderValue(
				{ state: '{{input.empty}}', missing: '{{input.missing}}', count: '{{input.count}}' },
				ctx,
			),
		).toEqual({ count: 5 });
	});
});

describe('renderPath', () => {
	it('encodes values so they cannot add segments', () => {
		const result = renderPath('/repos/{{input.owner}}', {
			input: { owner: '../admin?x=1' },
			auth: {},
		});
		expect(result).toBe('/repos/..%2Fadmin%3Fx%3D1');
	});
});

describe('collectRefs', () => {
	it('collects references deeply', () => {
		expect(collectRefs({ a: '{{input.x}}', b: ['{{auth.y}}'] })).toEqual([
			{ kind: 'ref', root: 'input', path: ['x'] },
			{ kind: 'ref', root: 'auth', path: ['y'] },
		]);
	});
});
