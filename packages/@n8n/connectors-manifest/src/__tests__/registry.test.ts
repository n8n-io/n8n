import { fetchRegistry, resolveRegistryUrl, sha256Hex, type FetchFn } from '../registry';
import { makeManifest } from './fixtures';

function fakeFetch(files: Record<string, string>): FetchFn {
	return async (url) => {
		const text = files[url];
		return {
			ok: text !== undefined,
			status: text === undefined ? 404 : 200,
			text: async () => text ?? '',
		};
	};
}

async function indexFor(
	entries: Array<{ slug: string; path: string; text: string; kind?: string }>,
) {
	return JSON.stringify({
		protocolVersion: 1,
		name: 'test',
		integrations: await Promise.all(
			entries.map(async (e) => ({
				slug: e.slug,
				version: '0.1.0',
				path: e.path,
				sha256: await sha256Hex(e.text),
				kind: e.kind ?? 'manifest',
			})),
		),
	});
}

describe('resolveRegistryUrl', () => {
	it('resolves relative to the endpoint directory', () => {
		expect(resolveRegistryUrl('http://localhost/registry/n8n', 'github.json')).toBe(
			'http://localhost/registry/n8n/github.json',
		);
	});
});

describe('fetchRegistry', () => {
	const endpoint = 'http://registry.test/n8n';
	const manifestText = JSON.stringify(makeManifest());

	it('loads valid entries', async () => {
		const files = {
			[`${endpoint}/index.json`]: await indexFor([
				{ slug: 'github', path: 'github.json', text: manifestText },
			]),
			[`${endpoint}/github.json`]: manifestText,
		};
		const result = await fetchRegistry(endpoint, fakeFetch(files));
		expect(result.errors).toEqual([]);
		expect(result.entries).toHaveLength(1);
		expect(result.entries[0].kind).toBe('manifest');
	});

	it('reports a hash mismatch without failing other entries', async () => {
		const other = JSON.stringify(makeManifest({ slug: 'other' }));
		const files = {
			[`${endpoint}/index.json`]: await indexFor([
				{ slug: 'github', path: 'github.json', text: 'something else' },
				{ slug: 'other', path: 'other.json', text: other },
			]),
			[`${endpoint}/github.json`]: manifestText,
			[`${endpoint}/other.json`]: other,
		};
		const result = await fetchRegistry(endpoint, fakeFetch(files));
		expect(result.entries).toHaveLength(1);
		expect(result.errors).toEqual([
			{ slug: 'github', message: 'The file hash does not match the index' },
		]);
	});

	it('reports schema errors', async () => {
		const bad = JSON.stringify({ slug: 'github' });
		const files = {
			[`${endpoint}/index.json`]: await indexFor([
				{ slug: 'github', path: 'github.json', text: bad },
			]),
			[`${endpoint}/github.json`]: bad,
		};
		const result = await fetchRegistry(endpoint, fakeFetch(files));
		expect(result.errors[0].message).toContain('version');
	});

	it('throws when the index is missing', async () => {
		await expect(fetchRegistry(endpoint, fakeFetch({}))).rejects.toThrow('returned 404');
	});
});
