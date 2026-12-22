import { parseCatalog, parsePointer } from '../catalog-validation';

const REVISION = '0123456789abcdef';

const catalogText = (overrides: Record<string, unknown> = {}) =>
	JSON.stringify({
		schemaVersion: 1,
		revision: REVISION,
		notice: 'Test notice',
		providers: { openai: { models: { 'gpt-x': { name: 'GPT X' } } } },
		...overrides,
	});

describe('parsePointer', () => {
	it('returns the revision', () => {
		expect(parsePointer(`{ "revision": "${REVISION}" }`)).toEqual({ ok: true, value: REVISION });
	});

	it('ignores other fields', () => {
		expect(parsePointer(`{ "revision": "${REVISION}", "extra": 1 }`)).toEqual({
			ok: true,
			value: REVISION,
		});
	});

	it.each([
		['not JSON', '<html>'],
		['a list', `["${REVISION}"]`],
		['no revision', '{}'],
		['a short revision', '{ "revision": "abc" }'],
		['an upper-case revision', '{ "revision": "0123456789ABCDEF" }'],
		['path characters', '{ "revision": "../../../etc/pass" }'],
	])('rejects %s', (_name, text) => {
		expect(parsePointer(text).ok).toBe(false);
	});
});

describe('parseCatalog', () => {
	it('returns a valid catalog', () => {
		const result = parseCatalog(catalogText());

		expect(result.ok && result.value.providers.openai.models['gpt-x'].name).toBe('GPT X');
	});

	it('accepts an unknown field', () => {
		expect(parseCatalog(catalogText({ newField: true })).ok).toBe(true);
	});

	it('rejects text that is not JSON', () => {
		expect(parseCatalog('{"schemaVersion": 1,')).toEqual({
			ok: false,
			reason: 'The catalog is not valid JSON',
			breaksContract: false,
		});
	});

	it('says that a schema problem breaks the contract', () => {
		const result = parseCatalog(catalogText({ schemaVersion: 2 }));

		expect(result).toMatchObject({ ok: false, breaksContract: true });
	});

	it('names the first schema problem by code and path, without values from the body', () => {
		const result = parseCatalog(
			catalogText({ providers: { openai: { models: { m: { releaseDate: 'secret-value' } } } } }),
		);

		expect(result.ok).toBe(false);
		expect(!result.ok && result.reason).toContain('providers.openai.models.m.releaseDate');
		expect(!result.ok && result.reason).not.toContain('secret-value');
	});

	it('cuts and escapes a long ID in the reason', () => {
		const longId = `x\n${'y'.repeat(1000)}`;
		const result = parseCatalog(
			catalogText({ providers: { openai: { models: { [longId]: { releaseDate: 'x' } } } } }),
		);

		expect(!result.ok && result.reason.length).toBeLessThan(300);
		expect(!result.ok && result.reason).not.toContain('\n');
	});

	it('drops a "__proto__" key without a change to any prototype', () => {
		const text = `{"schemaVersion":1,"revision":"${REVISION}","notice":"n","providers":{"__proto__":{"models":{}},"openai":{"models":{"__proto__":{"name":"x"}}}}}`;
		const result = parseCatalog(text);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(Object.keys(result.value.providers)).toEqual(['openai']);
		expect(Object.keys(result.value.providers.openai.models)).toEqual([]);
		expect(Object.getPrototypeOf(result.value.providers)).toBe(Object.prototype);
		expect(Object.getPrototypeOf(result.value.providers.openai.models)).toBe(Object.prototype);
	});

	it('does not throw for deeply nested input', () => {
		const deep = `${'['.repeat(10_000)}${']'.repeat(10_000)}`;

		const text = catalogText({ newField: 0 }).replace('"newField":0', `"newField":${deep}`);

		expect(() => parseCatalog(text)).not.toThrow();
	});
});
