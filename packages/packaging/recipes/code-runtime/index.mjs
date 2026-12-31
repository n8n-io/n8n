import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const recipeDirectory = import.meta.dirname;
const manifestName = '.code-runtime-manifest.json';

function archiveName(version, architecture) {
	const volumeVersion = version.toLowerCase().replaceAll('+', '_');
	return `n8n-code-runtime-js-${volumeVersion}-${architecture}`;
}

async function build(run, architecture, target, options) {
	await run('docker', [
		'buildx',
		'build',
		'--platform',
		`linux/${architecture}`,
		'--target',
		target,
		...options,
		recipeDirectory,
	]);
}

export default {
	name: archiveName,

	/** `inputDirectory` is the build output of `@n8n/code-runtime-js`. */
	async stage({ directory, inputDirectory, sourceImage, version, architecture, run }) {
		if (!inputDirectory || sourceImage) {
			throw new Error('The code runtime recipe needs the build output of @n8n/code-runtime-js');
		}
		await build(run, architecture, 'volume', [
			'--build-context',
			`runtime=${inputDirectory}`,
			'--output',
			`type=local,dest=${directory}`,
		]);
		await writeFile(
			join(directory, manifestName),
			`${JSON.stringify({ schemaVersion: 1, n8nVersion: version })}\n`,
		);
	},

	async smokeTest({ directory, version, architecture, run }) {
		const manifest = JSON.parse(await readFile(join(directory, manifestName), 'utf8'));
		if (manifest.n8nVersion !== version) {
			throw new Error(`Code runtime version ${manifest.n8nVersion} does not match ${version}`);
		}
		await build(run, architecture, 'smoke', [
			'--build-context',
			`extracted-volume=${directory}`,
			'--no-cache-filter',
			'smoke',
			'--output',
			'type=cacheonly',
		]);
	},
};
