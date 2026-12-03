import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { packVolume } from './pack-volume.mjs';

const { values } = parseArgs({
	options: {
		recipe: { type: 'string' },
		version: { type: 'string' },
		input: { type: 'string' },
		output: { type: 'string' },
	},
});

if (!/^[a-z][a-z0-9-]*$/.test(values.recipe ?? '') || !values.version || !values.output) {
	throw new Error(
		'Usage: node cli.mjs --recipe <id> --version <version> --output <dir> [--input <dir>]',
	);
}

const { default: recipe } = await import(`./recipes/${values.recipe}/index.mjs`);
const result = await packVolume(recipe, {
	version: values.version,
	inputDirectory: values.input && resolve(values.input),
	outputDirectory: values.output,
});
console.log(JSON.stringify(result));
if (process.env.GITHUB_OUTPUT) {
	await appendFile(process.env.GITHUB_OUTPUT, `path=${result.path}\n`);
}
