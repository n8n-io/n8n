import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { readJsonFile } from './read-json-file.mjs';

describe('readJsonFile', () => {
	const directory = mkdtempSync(join(tmpdir(), 'read-json-file-'));
	after(() => rmSync(directory, { recursive: true, force: true }));

	function writeFile(name, text) {
		const path = join(directory, name);
		writeFileSync(path, text);
		return path;
	}

	it('returns the parsed content of a file', () => {
		const path = writeFile('plain.json', '{"a":[1,2]}');

		assert.deepEqual(readJsonFile(path), { a: [1, 2] });
	});

	it('reads a file that starts with a byte order mark', () => {
		const path = writeFile('bom.json', '﻿[1]');

		assert.deepEqual(readJsonFile(path), [1]);
	});

	it('throws an error that names a file that does not exist', () => {
		const path = join(directory, 'missing.json');

		assert.throws(() => readJsonFile(path), {
			message: new RegExp(`^Cannot read ${path.replaceAll('.', '\\.')}: ENOENT`),
		});
	});

	it('throws an error that names a file with text that is not JSON', () => {
		const path = writeFile('broken.json', '{');

		assert.throws(() => readJsonFile(path), {
			message: new RegExp(`^Cannot read ${path.replaceAll('.', '\\.')}: `),
		});
	});
});
