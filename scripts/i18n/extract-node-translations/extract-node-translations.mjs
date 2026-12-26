#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { isMainModule } from '../shared/is-main-module.mjs';
import { readJsonFile } from '../shared/read-json-file.mjs';
import { extractNodeTranslations, USAGE } from './extract-node-translations.lib.mjs';

const OPTIONS = {
	nodes: { type: 'string' },
	includeCredentials: { type: 'boolean' },
	credentials: { type: 'string' },
	node: { type: 'string', multiple: true },
	output: { type: 'string' },
};

export function run({ argv, stderr }) {
	let parsedArgs;
	try {
		parsedArgs = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
	} catch (error) {
		stderr.write(`${error.message}\n${USAGE}`);
		return 1;
	}

	const {
		nodes: nodesPath,
		credentials: credentialsPath,
		includeCredentials = false,
		output: outputDir,
	} = parsedArgs.values;
	if (!nodesPath || !outputDir || (includeCredentials && !credentialsPath)) {
		stderr.write(USAGE);
		return 1;
	}
	if (credentialsPath && !includeCredentials) {
		stderr.write(`The option --credentials needs the option --includeCredentials.\n${USAGE}`);
		return 1;
	}

	let result;
	try {
		const nodes = readJsonArray(nodesPath);
		const credentials = includeCredentials ? readJsonArray(credentialsPath) : [];
		const requestedNodes = parsedArgs.values.node ?? [];

		result = extractNodeTranslations({
			nodes,
			credentials,
			requestedNodes,
			includeCredentials,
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

	if (result.conflicts.length > 0) {
		stderr.write(
			`Keys with texts that the files cannot keep apart: ${result.conflicts.length}. These keys have no entry, so each text stays in English. To translate them, add the key to the file by hand.\n`,
		);
		for (const { file, key, englishTexts } of result.conflicts) {
			stderr.write(
				`  ${file}: ${key}: ${englishTexts.map((text) => JSON.stringify(text)).join(' | ')}\n`,
			);
		}
	}

	stderr.write(
		`Node files: ${result.nodeFiles.length}. Credential files: ${result.credentialFiles.length}. Keys: ${result.keyCount}. Output folder: ${outputDir}.\n`,
	);
	return 0;
}

function readJsonArray(filePath) {
	const parsed = readJsonFile(filePath);
	if (!Array.isArray(parsed)) {
		throw new Error(`${filePath} must contain a JSON array.`);
	}
	return parsed;
}

function toOutputFiles(outputDir, { nodeFiles, credentialFiles }) {
	return [
		...nodeFiles.map(({ type, content }) => ({
			path: resolveOutputPath({ outputDir, folder: 'nodes', type }),
			content,
		})),
		...credentialFiles.map(({ type, content }) => ({
			path: resolveOutputPath({ outputDir, folder: 'credentials', type }),
			content,
		})),
	];
}

// A type name comes from the input file, so the path must stay inside its folder.
function resolveOutputPath({ outputDir, folder, type }) {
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

if (isMainModule(import.meta.url)) {
	process.exitCode = run({ argv: process.argv.slice(2), stderr: process.stderr });
}
