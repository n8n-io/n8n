import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { findOutOfDate, listGeneratedFiles, listOf } from './check';
import { findBreakingChanges, loadProperties } from './contract';
import { generate } from './generate';
import { N8N_NODE_CONFIG } from './n8n-node.config';

function fail(lines: string[]) {
	console.error(`\n${lines.join('\n')}`);
	process.exitCode = 1;
}

async function main() {
	const { check, base } = parseArgs({
		options: { check: { type: 'boolean', default: false }, base: { type: 'string' } },
	}).values;
	if (base !== undefined && !check) {
		fail(['--base works only with --check.']);
		return;
	}
	const { report, errors, properties, files } = await generate(N8N_NODE_CONFIG);
	console.log(report);
	if (errors.length > 0) {
		fail(listOf('The node cannot be generated:', errors));
		return;
	}

	if (base !== undefined) {
		const breaks = findBreakingChanges(await loadProperties(base), properties);
		if (breaks.length > 0) {
			fail([
				...listOf('These changes break saved workflows:', breaks),
				'See "Breaking changes" in packages/@n8n/n8n-node-codegen/README.md.',
			]);
		} else {
			console.log('\nNo breaking changes.');
		}
	}

	const file = N8N_NODE_CONFIG.outputFile;
	const dir = path.dirname(file);
	const name = path.relative(process.cwd(), dir);
	if (check) {
		const outOfDate = await findOutOfDate(file, files, properties);
		if (outOfDate.length > 0) {
			fail(outOfDate);
		} else {
			console.log(`\n${name} is up to date.`);
		}
		return;
	}

	const stale = (await listGeneratedFiles(dir)).filter((old) => old !== path.basename(file));
	await Promise.all(stale.map(async (old) => await rm(path.join(dir, old))));
	await Promise.all(
		[...files].map(
			async ([generated, content]) => await writeFile(path.join(dir, generated), content),
		),
	);
	console.log(`\nWrote ${files.size} files in ${name}.`);
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
