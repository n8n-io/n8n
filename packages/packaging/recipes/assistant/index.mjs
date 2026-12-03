import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { sha256 } from '../../pack-volume.mjs';

const recipeDirectory = import.meta.dirname;

async function build(run, target, options) {
	await run('docker', [
		'buildx',
		'build',
		'--platform',
		'linux/amd64',
		'--target',
		target,
		...options,
		recipeDirectory,
	]);
}

export default {
	name: (version) => `n8n-assistant-${version}`,

	async stage({ directory, inputDirectory, run }) {
		if (!inputDirectory) {
			throw new Error('The Assistant recipe needs staged release inputs');
		}

		await build(run, 'volume', [
			'--build-context',
			`workspace=${inputDirectory}`,
			'--output',
			`type=local,dest=${directory}`,
		]);
	},

	async smokeTest({ directory, run }) {
		const readJson = async (name) => JSON.parse(await readFile(join(directory, name), 'utf8'));
		const manifest = await readJson('.assistant-bundle-manifest.json');
		const knowledgeBase = await readJson('knowledge-base/.manifest.json');
		if (
			manifest.schemaVersion !== 1 ||
			manifest.packageJsonSha256 !== (await sha256(join(directory, 'package.json'))) ||
			!knowledgeBase.contentHash ||
			manifest.knowledgeBaseHash !== knowledgeBase.contentHash
		) {
			throw new Error('Assistant bundle manifest does not match the staged workspace');
		}
		await build(run, 'smoke', [
			'--build-context',
			`bundle=${directory}`,
			'--no-cache-filter',
			'smoke',
			'--output',
			'type=cacheonly',
		]);
	},
};
