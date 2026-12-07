import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { sha256 } from '../../pack-volume.mjs';

const recipeDirectory = import.meta.dirname;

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
	name: (version, architecture) =>
		`n8n-assistant-${version}${architecture === 'arm64' ? '-linux-arm64' : ''}`,

	async stage({ directory, inputDirectory, architecture, run }) {
		if (!inputDirectory) {
			throw new Error('The Assistant recipe needs staged release inputs');
		}

		await build(run, architecture, 'volume', [
			'--build-context',
			`workspace=${inputDirectory}`,
			'--output',
			`type=local,dest=${directory}`,
		]);
	},

	async smokeTest({ directory, version, architecture, run }) {
		const readJson = async (name) => JSON.parse(await readFile(join(directory, name), 'utf8'));
		const manifest = await readJson('.assistant-bundle-manifest.json');
		if (manifest.n8nVersion !== version) {
			throw new Error(`Assistant bundle version ${manifest.n8nVersion} does not match ${version}`);
		}
		const knowledgeBase = await readJson('knowledge-base/.manifest.json');
		if (
			manifest.schemaVersion !== 1 ||
			typeof manifest.workspaceFilesHash !== 'string' ||
			!/^[a-f0-9]{12}$/.test(manifest.workspaceFilesHash) ||
			manifest.packageJsonSha256 !== (await sha256(join(directory, 'package.json'))) ||
			!knowledgeBase.contentHash ||
			manifest.knowledgeBaseHash !== knowledgeBase.contentHash
		) {
			throw new Error('Assistant bundle manifest does not match the staged workspace');
		}
		await build(run, architecture, 'smoke', [
			'--build-context',
			`bundle=${directory}`,
			'--no-cache-filter',
			'smoke',
			'--output',
			'type=cacheonly',
		]);
	},
};
