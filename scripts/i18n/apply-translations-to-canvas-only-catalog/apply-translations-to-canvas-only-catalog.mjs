#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE =
	'Usage: node scripts/i18n/apply-translations-to-canvas-only-catalog/apply-translations-to-canvas-only-catalog.mjs <canvas-only-ui.json> <translated.json> > translated-ui.json\n';

function isPlainObject(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A locale file can nest keys (`{ "a": { "b": "…" } }`). The canvas-only catalog uses `a.b`.
function flatten(catalog, prefix = '', result = new Map()) {
	for (const [key, value] of Object.entries(catalog)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (isPlainObject(value)) flatten(value, path, result);
		else if (typeof value === 'string') result.set(path, value);
	}
	return result;
}

export function applyTranslations(canvasOnlyCatalog, translatedCatalog) {
	const translations = flatten(translatedCatalog);
	const catalog = {};
	const untranslated = [];
	for (const [key, value] of Object.entries(canvasOnlyCatalog)) {
		const translation = translations.get(key);
		if (translation === undefined) untranslated.push(key);
		catalog[key] = translation ?? value;
	}
	return { catalog, untranslated };
}

function readCatalog(path) {
	let catalog;
	try {
		catalog = JSON.parse(readFileSync(path, 'utf8'));
	} catch (error) {
		throw new Error(`Cannot read ${path}: ${error.message}`);
	}
	if (!isPlainObject(catalog)) throw new Error(`${path} must contain a JSON object.`);
	return catalog;
}

export function run({ argv, stdout, stderr }) {
	if (argv.length !== 2 || argv.some((argument) => argument.startsWith('-'))) {
		stderr.write(USAGE);
		return 1;
	}

	let canvasOnlyCatalog;
	let translatedCatalog;
	try {
		canvasOnlyCatalog = readCatalog(argv[0]);
		translatedCatalog = readCatalog(argv[1]);
	} catch (error) {
		stderr.write(`${error.message}\n`);
		return 1;
	}

	const { catalog, untranslated } = applyTranslations(canvasOnlyCatalog, translatedCatalog);
	stdout.write(`${JSON.stringify(catalog, null, '\t')}\n`);

	const total = Object.keys(catalog).length;
	let summary = `Translated ${total - untranslated.length} of ${total} keys.\n`;
	if (untranslated.length > 0) {
		summary += `${untranslated.length} ${untranslated.length === 1 ? 'key keeps' : 'keys keep'} the English text:\n`;
		summary += untranslated.map((key) => `  ${key}\n`).join('');
	}
	stderr.write(summary);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = run({
		argv: process.argv.slice(2),
		stdout: process.stdout,
		stderr: process.stderr,
	});
}
