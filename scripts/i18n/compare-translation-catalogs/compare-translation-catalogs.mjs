#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { flattenCatalog } from '../shared/flatten-catalog.mjs';
import {
	CATALOG_PATH,
	catalogUrl,
	compareCatalogs,
	parseVersion,
} from './compare-translation-catalogs.lib.mjs';

const USAGE =
	'Usage: node scripts/i18n/compare-translation-catalogs/compare-translation-catalogs.mjs <old> <new> > changes.json\n' +
	'<old> and <new> are n8n versions, such as 3.7.0, or paths to JSON files.\n';

const DOWNLOAD_TIMEOUT_MS = 60_000;

export async function run({ argv, stdout, stderr, fetch }) {
	if (argv.length !== 2 || argv.some((argument) => argument.startsWith('-'))) {
		stderr.write(USAGE);
		return 1;
	}

	let oldCatalog;
	let newCatalog;
	try {
		[oldCatalog, newCatalog] = await Promise.all(
			argv.map((argument) => loadCatalog(argument, fetch)),
		);
	} catch (error) {
		stderr.write(`${error.message}\n`);
		return 1;
	}

	const { added, changed, removed } = compareCatalogs(oldCatalog, newCatalog);
	stdout.write(`${JSON.stringify({ added, changed, removed }, null, '\t')}\n`);
	stderr.write(
		`Added ${Object.keys(added).length}, changed ${Object.keys(changed).length}, ` +
			`removed ${Object.keys(removed).length} keys.\n`,
	);
	return 0;
}

async function loadCatalog(argument, fetch) {
	const version = parseVersion(argument);
	const { label, text } = version
		? { label: `n8n ${version}`, text: await download(version, fetch) }
		: { label: argument, text: readFile(argument) };

	let catalog;
	try {
		catalog = JSON.parse(text);
	} catch (error) {
		throw new Error(`${label} is not valid JSON: ${error.message}`);
	}
	if (catalog === null || typeof catalog !== 'object' || Array.isArray(catalog)) {
		throw new Error(`${label} must contain a JSON object.`);
	}
	try {
		return flattenCatalog(catalog);
	} catch (error) {
		throw new Error(`${label}: ${error.message}.`);
	}
}

async function download(version, fetch) {
	const url = catalogUrl(version);
	let response;
	try {
		response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
	} catch (error) {
		throw new Error(`Cannot download ${url}: ${error.cause?.message ?? error.message}`);
	}
	if (response.status === 404) {
		throw new Error(
			`Version ${version} not found, or it has no English catalog at ${CATALOG_PATH}. ` +
				'The script supports n8n 1.96.0 and later.',
		);
	}
	if (!response.ok) {
		throw new Error(`Cannot download ${url}: HTTP ${response.status}`);
	}
	return await response.text();
}

function readFile(path) {
	try {
		return readFileSync(path, 'utf8');
	} catch (error) {
		throw new Error(`Cannot read ${path}: ${error.message}`);
	}
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
	process.exitCode = await run({
		argv: process.argv.slice(2),
		stdout: process.stdout,
		stderr: process.stderr,
		fetch: globalThis.fetch,
	});
}
