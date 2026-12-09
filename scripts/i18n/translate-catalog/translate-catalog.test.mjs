import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { run, translateCatalog } from './translate-catalog.mjs';

const temporaryDirectories = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function temporaryDirectory() {
	const directory = mkdtempSync(join(tmpdir(), 'translate-catalog-'));
	temporaryDirectories.push(directory);
	return directory;
}

function answer(translations, stopReason = 'end_turn') {
	return {
		stop_reason: stopReason,
		content: [{ type: 'text', text: JSON.stringify({ translations }) }],
	};
}

/** A client that answers each request with `respond(texts, request)` and records the requests. */
function fakeClient(respond = (texts) => answer(texts.map((text) => `es:${text}`))) {
	const requests = [];
	const create = async (request) => {
		requests.push(request);
		return await respond(JSON.parse(request.messages[0].content), request);
	};
	return { requests, beta: { messages: { create } } };
}

function sink() {
	const chunks = [];
	return { write: (text) => chunks.push(text), text: () => chunks.join('') };
}

describe('translateCatalog', () => {
	it('replaces each string with its translation and keeps the structure', async () => {
		const client = fakeClient();

		const { output, done, total, errors } = await translateCatalog({
			client,
			source: { 'generic.save': 'Save', nested: { cancel: 'Cancel' } },
			targetLang: 'es',
			stderr: sink(),
		});

		assert.deepEqual(output, { 'generic.save': 'es:Save', nested: { cancel: 'es:Cancel' } });
		assert.deepEqual({ done, total, errors }, { done: 2, total: 2, errors: [] });
		assert.match(client.requests[0].system, /ISO 639-1 code "es"/);
	});

	it('sends the strings in batches', async () => {
		const client = fakeClient();

		const { output } = await translateCatalog({
			client,
			source: { a: 'A', b: 'B', c: 'C' },
			targetLang: 'es',
			stderr: sink(),
			batchSize: 2,
		});

		assert.deepEqual(output, { a: 'es:A', b: 'es:B', c: 'es:C' });
		assert.deepEqual(
			client.requests.map((request) => request.messages[0].content),
			['["A","B"]', '["C"]'],
		);
	});

	it('does not translate a string that the existing output already has', async () => {
		const client = fakeClient();

		const { output } = await translateCatalog({
			client,
			source: { a: 'A', b: 'B' },
			existing: { a: 'Á', b: 'B' },
			targetLang: 'es',
			stderr: sink(),
		});

		assert.deepEqual(output, { a: 'Á', b: 'es:B' });
		assert.equal(client.requests[0].messages[0].content, '["B"]');
	});

	it('sends a new request when the number of translations is wrong', async () => {
		let calls = 0;
		const client = fakeClient((texts) => answer(calls++ === 0 ? [] : texts.map(() => 'ok')));

		const { output, errors } = await translateCatalog({
			client,
			source: { a: 'A' },
			targetLang: 'es',
			stderr: sink(),
		});

		assert.deepEqual(output, { a: 'ok' });
		assert.deepEqual(errors, []);
		assert.equal(client.requests.length, 2);
	});

	it('does not repeat a request that the API rejects', async () => {
		const client = fakeClient(() => {
			throw Object.assign(new Error('invalid x-api-key'), { status: 401 });
		});

		const { output, done, errors } = await translateCatalog({
			client,
			source: { a: 'A' },
			targetLang: 'es',
			stderr: sink(),
		});

		assert.deepEqual(output, { a: 'A' });
		assert.equal(done, 0);
		assert.equal(errors[0].message, 'invalid x-api-key');
		assert.equal(client.requests.length, 1);
	});

	it('reports an error when the model does not finish its answer', async () => {
		const client = fakeClient((texts) => answer(texts, 'max_tokens'));

		const { errors } = await translateCatalog({
			client,
			source: { a: 'A' },
			targetLang: 'es',
			stderr: sink(),
		});

		assert.equal(errors[0].message, 'The model stopped with "max_tokens"');
	});
});

describe('run', () => {
	it('writes <targetLang>.json next to the source file', async () => {
		const directory = temporaryDirectory();
		const sourcePath = join(directory, 'ui.untranslated.json');
		writeFileSync(sourcePath, JSON.stringify({ a: 'A' }));

		const code = await run({ argv: [sourcePath, 'de'], client: fakeClient(), stderr: sink() });

		assert.equal(code, 0);
		assert.equal(readFileSync(join(directory, 'de.json'), 'utf8'), '{\n\t"a": "es:A"\n}\n');
		assert.deepEqual(JSON.parse(readFileSync(sourcePath, 'utf8')), { a: 'A' });
	});

	it('continues from the output file of an earlier run', async () => {
		const directory = temporaryDirectory();
		const sourcePath = join(directory, 'source.json');
		const outputPath = join(directory, 'out.json');
		writeFileSync(sourcePath, JSON.stringify({ a: 'A', b: 'B' }));
		writeFileSync(outputPath, JSON.stringify({ a: 'Á', b: 'B' }));
		const client = fakeClient();

		const code = await run({ argv: [sourcePath, 'es', outputPath], client, stderr: sink() });

		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(readFileSync(outputPath, 'utf8')), { a: 'Á', b: 'es:B' });
		assert.equal(client.requests.length, 1);
	});

	it('returns 1 and tells how to continue when a request fails', async () => {
		const directory = temporaryDirectory();
		const sourcePath = join(directory, 'source.json');
		writeFileSync(sourcePath, JSON.stringify({ a: 'A' }));
		const client = fakeClient(() => {
			throw Object.assign(new Error('invalid x-api-key'), { status: 401 });
		});
		const stderr = sink();

		const code = await run({ argv: [sourcePath], client, stderr });

		assert.equal(code, 1);
		assert.match(stderr.text(), /invalid x-api-key\nStopped with 0 of 1 strings/);
	});

	it('refuses to write the output over the source file', async () => {
		const stderr = sink();

		const code = await run({ argv: ['es.json', 'es'], client: fakeClient(), stderr });

		assert.equal(code, 1);
		assert.equal(stderr.text(), 'The output file must not be the source file.\n');
	});

	it('prints the usage when the source file is missing', async () => {
		const stderr = sink();

		const code = await run({ argv: [], client: fakeClient(), stderr });

		assert.equal(code, 1);
		assert.match(stderr.text(), /^Usage: /);
	});
});
