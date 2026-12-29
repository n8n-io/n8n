import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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

	async stage({ directory, inputDirectory, sourceImage, architecture, run }) {
		if (Boolean(inputDirectory) === Boolean(sourceImage)) {
			throw new Error('The Assistant recipe needs either staged inputs or a release image');
		}
		if (sourceImage && !/^[^@\s]+@sha256:[a-f0-9]{64}$/.test(sourceImage)) {
			throw new Error('The Assistant release image must be pinned by digest');
		}

		const imageInputs = sourceImage
			? await mkdtemp(join(tmpdir(), 'n8n-volume-input-'))
			: undefined;
		try {
			if (imageInputs) {
				await build(run, architecture, 'volume-input', [
					'--file',
					join(recipeDirectory, 'runtime-input.Dockerfile'),
					'--build-context',
					`n8n-runtime=docker-image://${sourceImage}`,
					'--output',
					`type=local,dest=${imageInputs}`,
				]);
			}

			await build(run, architecture, 'volume', [
				'--build-context',
				`workspace=${imageInputs ?? inputDirectory}`,
				'--output',
				`type=local,dest=${directory}`,
			]);
		} finally {
			if (imageInputs) await rm(imageInputs, { recursive: true, force: true });
		}
	},

	async smokeTest({ directory, version, architecture, run }) {
		const readJson = async (name) => JSON.parse(await readFile(join(directory, name), 'utf8'));
		const manifest = await readJson('.assistant-bundle-manifest.json');
		if (manifest.n8nVersion !== version) {
			throw new Error(`Assistant bundle version ${manifest.n8nVersion} does not match ${version}`);
		}
		const knowledgeBase = await readJson('knowledge-base/.manifest.json');
		const sdkBundle = await readJson('.n8n-packages/manifest.json').catch(() => null);
		if (
			manifest.schemaVersion !== 1 ||
			typeof manifest.workspaceFilesHash !== 'string' ||
			!/^[a-f0-9]{12}$/.test(manifest.workspaceFilesHash) ||
			manifest.packageJsonSha256 !== (await sha256(join(directory, 'package.json'))) ||
			!knowledgeBase.contentHash ||
			manifest.knowledgeBaseHash !== knowledgeBase.contentHash ||
			sdkBundle?.schemaVersion !== 1 ||
			!Array.isArray(sdkBundle.packages) ||
			sdkBundle.packages.length === 0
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
