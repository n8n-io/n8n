#!/usr/bin/env node
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { extractNodeTranslations } from './extract-node-translations.lib.mjs';

const USAGE =
	'Usage: node scripts/i18n/extract-node-translations/extract-node-translations.mjs --nodes <nodes.json> --credentials <credentials.json> [--node <node type> ...] --output <folder>\n';

const OPTIONS = {
	nodes: { type: 'string' },
	credentials: { type: 'string' },
	node: { type: 'string', multiple: true },
	output: { type: 'string' },
};

// Some browsers on Windows save a byte order mark at the start of a file.
const BYTE_ORDER_MARK = /^﻿/;

export function run({ argv, stderr }) {
	let parsedArgs;
	try {
		parsedArgs = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
	} catch (error) {
		stderr.write(`${error.message}\n${USAGE}`);
		return 1;
	}

	const { nodes: nodesPath, credentials: credentialsPath, output: outputDir } = parsedArgs.values;
	if (!nodesPath || !credentialsPath || !outputDir) {
		stderr.write(USAGE);
		return 1;
	}

	let result;
	try {
		result = extractNodeTranslations({
			nodes: readJsonArray(nodesPath),
			credentials: readJsonArray(credentialsPath),
			requestedNodes: parsedArgs.values.node ?? [],
		});
		writeOutputFiles(toOutputFiles(outputDir, result));
	} catch (error) {
		stderr.write(`${error.message}\n`);
		return 1;
	}

	for (const { type, triggerType } of result.triggerHints) {
		stderr.write(
			`${type} has the trigger node ${triggerType}. Add --node ${triggerType} to also write its file.\n`,
		);
	}
	for (const name of result.missingCredentialTypes) {
		stderr.write(
			`Credential type "${name}" is not in ${credentialsPath}. No file written for it.\n`,
		);
	}

	const nodeFileCount = countOf(result.nodeFiles.length, 'node file', 'node files');
	const credentialFileCount = countOf(
		result.credentialFiles.length,
		'credential file',
		'credential files',
	);
	stderr.write(
		`Wrote ${nodeFileCount} and ${credentialFileCount} with ${result.keyCount} keys to ${outputDir}.\n`,
	);
	return 0;
}

function readJsonArray(filePath) {
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(filePath, 'utf8').replace(BYTE_ORDER_MARK, ''));
	} catch (error) {
		throw new Error(`Cannot read ${filePath}: ${error.message}`);
	}

	if (!Array.isArray(parsed)) {
		throw new Error(`${filePath} must contain a JSON array.`);
	}
	return parsed;
}

function toOutputFiles(outputDir, { nodeFiles, credentialFiles }) {
	return [
		...nodeFiles.map(({ type, content }) => ({
			path: resolveOutputPath(outputDir, 'nodes', type),
			content,
		})),
		...credentialFiles.map(({ type, content }) => ({
			path: resolveOutputPath(outputDir, 'credentials', type),
			content,
		})),
	];
}

// A type name comes from the input file, so the path must stay inside its folder.
function resolveOutputPath(outputDir, folder, type) {
	const folderPath = resolve(outputDir, folder);
	const filePath = resolve(folderPath, `${type}.json`);
	if (!filePath.startsWith(`${folderPath}${sep}`)) {
		throw new Error(`Type "${type}" is not a valid file name.`);
	}
	return filePath;
}

function writeOutputFiles(outputFiles) {
	for (const { path, content } of outputFiles) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, `${JSON.stringify(content, null, '\t')}\n`);
	}
}

function countOf(count, singular, plural) {
	return `${count} ${count === 1 ? singular : plural}`;
}

// Node resolves symbolic links in import.meta.url but not in process.argv[1].
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
	process.exitCode = run({ argv: process.argv.slice(2), stderr: process.stderr });
}
