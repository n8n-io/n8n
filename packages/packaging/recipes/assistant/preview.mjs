import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { run } from '../../pack-volume.mjs';

const { values } = parseArgs({
	options: {
		source: { type: 'string' },
		output: { type: 'string' },
		architecture: { type: 'string', default: 'amd64' },
		help: { type: 'boolean', short: 'h' },
	},
});

if (values.help) {
	console.log(
		'Usage: pnpm --filter @n8n/packaging preview:assistant [--source <built-checkout>] [--output <directory>] [--architecture amd64|arm64]',
	);
} else {
	await preview();
}

async function preview() {
	const cwd = process.env.INIT_CWD ?? process.cwd();
	const source = values.source
		? resolve(cwd, values.source)
		: resolve(import.meta.dirname, '../../../..');
	const { version } = JSON.parse(await readFile(join(source, 'packages/cli/package.json'), 'utf8'));
	const work = await mkdtemp(join(tmpdir(), 'n8n-assistant-preview-'));
	const input = join(work, 'input');
	let output;
	try {
		await run(process.execPath, [join(import.meta.dirname, 'stage-input.mjs'), input, source]);
		if (values.output) {
			output = resolve(cwd, values.output);
		} else {
			const outputRoot = resolve(import.meta.dirname, '../../.output');
			await mkdir(outputRoot, { recursive: true });
			output = await mkdtemp(join(outputRoot, 'assistant-'));
		}
		await run(
			process.execPath,
			[
				resolve(import.meta.dirname, '../../cli.mjs'),
				'--recipe',
				'assistant',
				'--version',
				version,
				'--architecture',
				values.architecture,
				'--input',
				input,
				'--output',
				output,
			],
			{ stdio: 'inherit' },
		);
	} catch (error) {
		if (output && !values.output) await rm(output, { recursive: true, force: true });
		throw error;
	} finally {
		await rm(work, { recursive: true, force: true });
	}
	console.log(`Output directory: ${output}`);
}
