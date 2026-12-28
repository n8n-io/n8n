import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { catalogUrl, compareCatalogs, parseVersion } from './compare-translation-catalogs.lib.mjs';
import { run } from './compare-translation-catalogs.mjs';

const temporaryDirectories = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function writeCatalogs(files) {
	const directory = mkdtempSync(join(tmpdir(), 'compare-translation-catalogs-'));
	temporaryDirectories.push(directory);
	const paths = {};
	for (const [name, content] of Object.entries(files)) {
		paths[name] = join(directory, name);
		writeFileSync(paths[name], typeof content === 'string' ? content : JSON.stringify(content));
	}
	return paths;
}

function capture() {
	const output = { stdout: '', stderr: '' };
	return {
		output,
		stdout: { write: (text) => (output.stdout += text) },
		stderr: { write: (text) => (output.stderr += text) },
	};
}

// Answers each URL with the given body, status or error. Records the requested URLs.
function fakeFetch(responses) {
	const requests = [];
	const fetch = async (url) => {
		requests.push(url);
		const response = responses[url] ?? { status: 404, body: '404: Not Found' };
		if (response instanceof Error) throw response;
		const body = typeof response.body === 'string' ? response.body : JSON.stringify(response.body);
		return new Response(body, { status: response.status ?? 200 });
	};
	return { fetch, requests };
}

function noFetch() {
	throw new Error('The test must not download anything');
}

describe('compareCatalogs', () => {
	it('finds added, changed and removed keys, in the order of the new and old catalogs', () => {
		const oldCatalog = { 'b.removed': 'B', 'a.same': 'A', 'c.changed': 'Old', 'd.removed': 'D' };
		const newCatalog = { 'z.added': 'Z', 'c.changed': 'New', 'a.same': 'A', 'y.added': 'Y' };

		const result = compareCatalogs(oldCatalog, newCatalog);

		assert.deepEqual(Object.entries(result.added), [
			['z.added', 'Z'],
			['y.added', 'Y'],
		]);
		assert.deepEqual(result.changed, { 'c.changed': { old: 'Old', new: 'New' } });
		assert.deepEqual(Object.entries(result.removed), [
			['b.removed', 'B'],
			['d.removed', 'D'],
		]);
	});

	it('gives empty sections for equal catalogs', () => {
		const catalog = { 'a.key': 'A' };

		assert.deepEqual(compareCatalogs(catalog, { ...catalog }), {
			added: {},
			changed: {},
			removed: {},
		});
	});

	it('counts a change in whitespace as a change', () => {
		const result = compareCatalogs({ 'a.key': 'Save' }, { 'a.key': 'Save ' });

		assert.deepEqual(result.changed, { 'a.key': { old: 'Save', new: 'Save ' } });
	});

	it('compares the raw value of a key that links to another key', () => {
		const result = compareCatalogs(
			{ 'a.link': '@:b.text', 'b.text': 'Admin' },
			{ 'a.link': '@:b.text', 'b.text': 'Administrator' },
		);

		assert.deepEqual(result.changed, { 'b.text': { old: 'Admin', new: 'Administrator' } });
	});

	it('keeps a key named __proto__ as a normal key', () => {
		const result = compareCatalogs({}, JSON.parse('{"__proto__": "P"}'));

		assert.deepEqual(Object.keys(result.added), ['__proto__']);
	});
});

describe('parseVersion', () => {
	it('reads a version with or without the n8n@ prefix', () => {
		assert.equal(parseVersion('3.7.0'), '3.7.0');
		assert.equal(parseVersion('n8n@3.7.0'), '3.7.0');
	});

	it('returns null for a file path or another text', () => {
		for (const argument of ['en.json', './3.7.0.json', '3.7', 'v3.7.0', '3.7.0-beta']) {
			assert.equal(parseVersion(argument), null, argument);
		}
	});

	it('builds the URL of the catalog at the tag of the version', () => {
		assert.equal(
			catalogUrl('3.7.0'),
			'https://raw.githubusercontent.com/n8n-io/n8n/n8n%403.7.0/packages/frontend/@n8n/i18n/src/locales/en.json',
		);
	});
});

describe('run', () => {
	it('prints the changes as JSON on stdout and the counts on stderr', async () => {
		const paths = writeCatalogs({
			'old.json': { 'a.key': 'A', 'b.key': 'Old', 'c.key': 'C' },
			'new.json': { 'a.key': 'A', 'b.key': 'New', 'd.key': 'D' },
		});
		const io = capture();

		const code = await run({ argv: [paths['old.json'], paths['new.json']], fetch: noFetch, ...io });

		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(io.output.stdout), {
			added: { 'd.key': 'D' },
			changed: { 'b.key': { old: 'Old', new: 'New' } },
			removed: { 'c.key': 'C' },
		});
		assert.equal(io.output.stderr, 'Added 1, changed 1, removed 1 keys.\n');
	});

	it('prints all sections when there are no changes', async () => {
		const paths = writeCatalogs({ 'old.json': { 'a.key': 'A' }, 'new.json': { 'a.key': 'A' } });
		const io = capture();

		const code = await run({ argv: [paths['old.json'], paths['new.json']], fetch: noFetch, ...io });

		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(io.output.stdout), { added: {}, changed: {}, removed: {} });
		assert.equal(io.output.stderr, 'Added 0, changed 0, removed 0 keys.\n');
	});

	it('prints the keys of nested objects as dotted keys', async () => {
		const paths = writeCatalogs({
			'old.json': { _reusableBaseText: { roles: { admin: 'Admin' } } },
			'new.json': { _reusableBaseText: { roles: { admin: 'Administrator' } } },
		});
		const io = capture();

		const code = await run({ argv: [paths['old.json'], paths['new.json']], fetch: noFetch, ...io });

		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(io.output.stdout).changed, {
			'_reusableBaseText.roles.admin': { old: 'Admin', new: 'Administrator' },
		});
	});

	it('downloads the catalogs of two versions', async () => {
		const { fetch, requests } = fakeFetch({
			[catalogUrl('3.6.0')]: { body: { 'a.key': 'A' } },
			[catalogUrl('3.7.0')]: { body: { 'a.key': 'A', 'b.key': 'B' } },
		});
		const io = capture();

		const code = await run({ argv: ['3.6.0', 'n8n@3.7.0'], fetch, ...io });

		assert.equal(code, 0);
		assert.deepEqual(requests, [catalogUrl('3.6.0'), catalogUrl('3.7.0')]);
		assert.deepEqual(JSON.parse(io.output.stdout).added, { 'b.key': 'B' });
	});

	it('compares a version with a file', async () => {
		const { fetch } = fakeFetch({ [catalogUrl('3.6.0')]: { body: { 'a.key': 'A' } } });
		const paths = writeCatalogs({ 'new.json': { 'a.key': 'A2' } });
		const io = capture();

		const code = await run({ argv: ['3.6.0', paths['new.json']], fetch, ...io });

		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(io.output.stdout).changed, { 'a.key': { old: 'A', new: 'A2' } });
	});

	it('fails when a version has no catalog', async () => {
		const { fetch } = fakeFetch({ [catalogUrl('3.7.0')]: { body: {} } });
		const io = capture();

		const code = await run({ argv: ['1.95.0', '3.7.0'], fetch, ...io });

		assert.equal(code, 1);
		assert.equal(io.output.stdout, '');
		assert.equal(
			io.output.stderr,
			'Version 1.95.0 not found, or it has no English catalog at ' +
				'packages/frontend/@n8n/i18n/src/locales/en.json. The script supports n8n 1.96.0 and later.\n',
		);
	});

	it('fails when the download fails', async () => {
		const networkError = new TypeError('fetch failed', {
			cause: new Error('getaddrinfo ENOTFOUND raw.githubusercontent.com'),
		});
		const { fetch } = fakeFetch({
			[catalogUrl('3.6.0')]: networkError,
			[catalogUrl('3.7.0')]: { body: {} },
		});
		const io = capture();

		const code = await run({ argv: ['3.6.0', '3.7.0'], fetch, ...io });

		assert.equal(code, 1);
		assert.equal(io.output.stdout, '');
		assert.equal(
			io.output.stderr,
			`Cannot download ${catalogUrl('3.6.0')}: getaddrinfo ENOTFOUND raw.githubusercontent.com\n`,
		);
	});

	it('fails when the server returns an error', async () => {
		const { fetch } = fakeFetch({
			[catalogUrl('3.6.0')]: { status: 503, body: 'Service Unavailable' },
			[catalogUrl('3.7.0')]: { body: {} },
		});
		const io = capture();

		const code = await run({ argv: ['3.6.0', '3.7.0'], fetch, ...io });

		assert.equal(code, 1);
		assert.equal(io.output.stderr, `Cannot download ${catalogUrl('3.6.0')}: HTTP 503\n`);
	});

	for (const [problem, content, message] of [
		['is not valid JSON', '{', /old\.json is not valid JSON: /],
		['is not a JSON object', '[]', /old\.json must contain a JSON object\.\n$/],
		[
			'has a value that is not a text or an object',
			{ 'a.key': 1 },
			/old\.json: the value of "a\.key" must be a text or an object\.\n$/,
		],
	]) {
		it(`fails when a file ${problem}`, async () => {
			const paths = writeCatalogs({ 'old.json': content, 'new.json': {} });
			const io = capture();

			const code = await run({
				argv: [paths['old.json'], paths['new.json']],
				fetch: noFetch,
				...io,
			});

			assert.equal(code, 1);
			assert.equal(io.output.stdout, '');
			assert.match(io.output.stderr, message);
		});
	}

	it('fails when a file does not exist', async () => {
		const io = capture();
		const missing = join(tmpdir(), 'compare-translation-catalogs-missing.json');

		const code = await run({ argv: [missing, missing], fetch: noFetch, ...io });

		assert.equal(code, 1);
		assert.match(
			io.output.stderr,
			/^Cannot read .*compare-translation-catalogs-missing\.json: ENOENT/,
		);
	});

	for (const argv of [[], ['3.7.0'], ['3.6.0', '3.7.0', '3.8.0'], ['--help', '3.7.0']]) {
		it(`fails with the usage for the arguments [${argv.join(' ')}]`, async () => {
			const io = capture();

			const code = await run({ argv, fetch: noFetch, ...io });

			assert.equal(code, 1);
			assert.match(
				io.output.stderr,
				/^Usage: node scripts\/i18n\/compare-translation-catalogs\/compare-translation-catalogs\.mjs <old> <new>/,
			);
		});
	}
});
