#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { extractNodeTranslations } from './extract-node-translations.lib.mjs';
import { fetchTypeFiles } from './fetch-type-files.mjs';

const SCRIPT = 'scripts/i18n/extract-node-translations/extract-node-translations.mjs';
const USAGE = `Usage: node ${SCRIPT} --nodes <nodes.json> --credentials <credentials.json> [--node <node type> ...] --output <folder>
   or: node ${SCRIPT} --host <n8n url> --email <email> [--node <node type> ...] --output <folder>
The password for --email is read from N8N_PASSWORD. An MFA code, if the account needs one, is read from N8N_MFA_CODE.
`;

const OPTIONS = {
	nodes: { type: 'string' },
	credentials: { type: 'string' },
	host: { type: 'string' },
	email: { type: 'string' },
	node: { type: 'string', multiple: true },
	output: { type: 'string' },
};

// Some browsers on Windows save a byte order mark at the start of a file.
const BYTE_ORDER_MARK = /^﻿/;

export async function run({ argv, stderr, env = process.env }) {
	let parsedArgs;
	try {
		parsedArgs = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
	} catch (error) {
		stderr.write(`${error.message}\n${USAGE}`);
		return 1;
	}

	const { values } = parsedArgs;
	const { output: outputDir, nodes: nodesPath, credentials: credentialsPath } = values;
	const readsFiles = Boolean(nodesPath && credentialsPath);
	const fetchesFromInstance = Boolean(values.host && values.email);
	if (!outputDir || readsFiles === fetchesFromInstance) {
		stderr.write(USAGE);
		return 1;
	}

	if (fetchesFromInstance && !env.N8N_PASSWORD) {
		stderr.write(`Set the environment variable N8N_PASSWORD.\n${USAGE}`);
		return 1;
	}

	let result;
	try {
		const { nodeDescriptions, credentialTypes } = readsFiles
			? {
					nodeDescriptions: readJsonArray(nodesPath),
					credentialTypes: readJsonArray(credentialsPath),
				}
			: await fetchTypeFiles({
					host: values.host,
					email: values.email,
					password: env.N8N_PASSWORD,
					mfaCode: env.N8N_MFA_CODE,
				});

		result = extractNodeTranslations({
			nodeDescriptions,
			credentialTypes,
			requestedTypes: values.node ?? [],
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
			`Credential type "${name}" is not in the credential types. No file written for it.\n`,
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

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
	process.exitCode = await run({ argv: process.argv.slice(2), stderr: process.stderr });
}
