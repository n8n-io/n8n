#!/usr/bin/env node
/**
 * Prints the keys of an `en.json` catalog that a user of the canvas-only editor can see.
 *
 * Usage: node scripts/i18n/extract-canvas-only-keys.mjs <en.json> > ui.json
 *
 * See README.md in this folder.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractCanvasOnlyKeys } from './extract-canvas-only-keys.lib.mjs';

const USAGE = 'Usage: node scripts/i18n/extract-canvas-only-keys.mjs <en.json> > ui.json\n';

export function run({ argv, root, config, stdout, stderr }) {
	if (argv.length !== 1 || argv[0].startsWith('-')) {
		stderr.write(USAGE);
		return 1;
	}

	const inputPath = argv[0];
	let catalog;
	try {
		catalog = JSON.parse(readFileSync(inputPath, 'utf8'));
	} catch (error) {
		stderr.write(`Cannot read ${inputPath}: ${error.message}\n`);
		return 1;
	}
	if (catalog === null || typeof catalog !== 'object' || Array.isArray(catalog)) {
		stderr.write(`${inputPath} must contain a JSON object.\n`);
		return 1;
	}

	let result;
	try {
		result = extractCanvasOnlyKeys({ root, catalog, config });
	} catch (error) {
		stderr.write(`${error.message}\n`);
		return 1;
	}

	const { keys, warnings } = result;
	stdout.write(`${JSON.stringify(keys, null, '\t')}\n`);

	let summary = `Kept ${Object.keys(keys).length} of ${Object.keys(catalog).length} keys.\n`;
	if (warnings.length > 0) {
		summary += `${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}:\n`;
		summary += warnings.map((warning) => `  ${warning}\n`).join('');
	}
	stderr.write(summary);
	return 0;
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
	const scriptDir = dirname(scriptPath);
	process.exitCode = run({
		argv: process.argv.slice(2),
		root: resolve(scriptDir, '../..'),
		config: JSON.parse(readFileSync(resolve(scriptDir, 'canvas-only.config.json'), 'utf8')),
		stdout: process.stdout,
		stderr: process.stderr,
	});
}
