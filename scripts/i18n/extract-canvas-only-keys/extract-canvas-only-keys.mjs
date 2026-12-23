#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { flattenCatalog } from '../shared/flatten-catalog.mjs';
import { isMainModule } from '../shared/is-main-module.mjs';
import { readJsonFile } from '../shared/read-json-file.mjs';
import { loadDesignSystemCatalog, prefixDesignSystemKeys } from './design-system-keys.mjs';
import { extractCanvasOnlyKeys } from './extract-canvas-only-keys.lib.mjs';

const USAGE =
	'Usage: node scripts/i18n/extract-canvas-only-keys/extract-canvas-only-keys.mjs [--warnings] <en.json> > ui.json\n';

/**
 * `designSystemCatalog`: the English catalog of the design system. The output adds each of its
 * keys with the `designSystem.` prefix.
 */
export function run({ argv, root, config, designSystemCatalog = {}, stdout, stderr }) {
	const showWarnings = argv[0] === '--warnings';
	const args = showWarnings ? argv.slice(1) : argv;
	if (args.length !== 1 || args[0].startsWith('-')) {
		stderr.write(USAGE);
		return 1;
	}

	const inputPath = args[0];
	let catalog;
	try {
		catalog = readJsonFile(inputPath);
	} catch (error) {
		stderr.write(`${error.message}\n`);
		return 1;
	}
	if (catalog === null || typeof catalog !== 'object' || Array.isArray(catalog)) {
		stderr.write(`${inputPath} must contain a JSON object.\n`);
		return 1;
	}
	try {
		// Groups of texts, such as `_reusableBaseText`, become dotted keys.
		// The code and the `@:key` links use these dotted keys.
		catalog = flattenCatalog(catalog);
	} catch (error) {
		stderr.write(`${inputPath}: ${error.message}.\n`);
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
	const designSystemKeys = prefixDesignSystemKeys(designSystemCatalog);
	stdout.write(`${JSON.stringify({ ...keys, ...designSystemKeys }, null, '\t')}\n`);

	let summary = `Kept ${Object.keys(keys).length} of ${Object.keys(catalog).length} keys.\n`;
	const designSystemKeyCount = Object.keys(designSystemKeys).length;
	if (designSystemKeyCount > 0) {
		summary += `Added ${designSystemKeyCount} design-system keys.\n`;
	}
	if (showWarnings && warnings.length > 0) {
		summary += `${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}:\n`;
		summary += warnings.map((warning) => `  ${warning}\n`).join('');
	}
	stderr.write(summary);
	return 0;
}

if (isMainModule(import.meta.url)) {
	const scriptDir = dirname(fileURLToPath(import.meta.url));
	const root = resolve(scriptDir, '../../..');
	process.exitCode = run({
		argv: process.argv.slice(2),
		root,
		config: JSON.parse(readFileSync(resolve(scriptDir, 'canvas-only.config.json'), 'utf8')),
		designSystemCatalog: await loadDesignSystemCatalog(root),
		stdout: process.stdout,
		stderr: process.stderr,
	});
}
