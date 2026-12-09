import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { applyTranslations, run } from './apply-translations-to-canvas-only-catalog.mjs';

const temporaryDirectories = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function writeCatalogs(canvasOnly, translated) {
	const directory = mkdtempSync(join(tmpdir(), 'apply-translations-'));
	temporaryDirectories.push(directory);
	const paths = [join(directory, 'ui.json'), join(directory, 'translated.json')];
	writeFileSync(paths[0], typeof canvasOnly === 'string' ? canvasOnly : JSON.stringify(canvasOnly));
	writeFileSync(paths[1], JSON.stringify(translated));
	return paths;
}

function runWith(argv) {
	let out = '';
	let err = '';
	const code = run({
		argv,
		stdout: { write: (text) => (out += text) },
		stderr: { write: (text) => (err += text) },
	});
	return { code, out, err };
}

describe('applyTranslations', () => {
	it('replaces the value of a key that the translated catalog has', () => {
		const { catalog, untranslated } = applyTranslations(
			{ 'generic.save': 'Save', 'generic.cancel': 'Cancel' },
			{ 'generic.save': 'Guardar' },
		);

		assert.deepEqual(catalog, { 'generic.save': 'Guardar', 'generic.cancel': 'Cancel' });
		assert.deepEqual(untranslated, ['generic.cancel']);
	});

	it('does not add keys that only the translated catalog has', () => {
		const { catalog } = applyTranslations({ a: 'A' }, { a: 'Á', b: 'B' });

		assert.deepEqual(catalog, { a: 'Á' });
	});

	it('keeps the key order of the canvas-only catalog', () => {
		const { catalog } = applyTranslations({ b: 'B', a: 'A' }, { a: 'Á', b: 'Bé' });

		assert.deepEqual(Object.keys(catalog), ['b', 'a']);
	});

	it('matches nested translated keys with dotted keys', () => {
		const { catalog } = applyTranslations(
			{ '_reusableBaseText.cancel': 'Cancel' },
			{ _reusableBaseText: { cancel: 'Cancelar' } },
		);

		assert.deepEqual(catalog, { '_reusableBaseText.cancel': 'Cancelar' });
	});

	it('ignores a translated value that is not a string', () => {
		const { catalog, untranslated } = applyTranslations({ a: 'A' }, { a: 1 });

		assert.deepEqual(catalog, { a: 'A' });
		assert.deepEqual(untranslated, ['a']);
	});
});

describe('run', () => {
	it('writes the catalog to stdout and the summary to stderr', () => {
		const { code, out, err } = runWith(writeCatalogs({ a: 'A', b: 'B' }, { a: 'Á' }));

		assert.equal(code, 0);
		assert.equal(out, '{\n\t"a": "Á",\n\t"b": "B"\n}\n');
		assert.equal(err, 'Translated 1 of 2 keys.\n1 key keeps the English text:\n  b\n');
	});

	it('prints the usage when an argument is missing', () => {
		const { code, out, err } = runWith(['ui.json']);

		assert.equal(code, 1);
		assert.equal(out, '');
		assert.match(err, /^Usage: /);
	});

	it('fails when a file does not contain a JSON object', () => {
		const paths = writeCatalogs('[]', {});
		const { code, err } = runWith(paths);

		assert.equal(code, 1);
		assert.equal(err, `${paths[0]} must contain a JSON object.\n`);
	});
});
