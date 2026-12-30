import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import recipe from './index.mjs';

const recipeDirectory = import.meta.dirname;
const repositoryRoot = join(recipeDirectory, '../../../..');
const manifestName = '.code-runtime-manifest.json';

async function createTemporaryDirectory(t) {
	const directory = await mkdtemp(join(tmpdir(), 'n8n-code-runtime-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	return directory;
}

async function stageVolume(t, version) {
	const directory = await createTemporaryDirectory(t);
	await recipe.stage({
		directory,
		inputDirectory: '/runtime-dist',
		version,
		architecture: 'amd64',
		run: async () => {},
	});
	return directory;
}

async function readManifest(directory) {
	return await readFile(join(directory, manifestName), 'utf8');
}

test('names the archive as n8n downloads it', () => {
	assert.equal(recipe.name('3.6.0', 'amd64'), 'n8n-code-runtime-js-3.6.0-amd64');
	assert.equal(
		recipe.name('2.42.0-RC.1+build5', 'arm64'),
		'n8n-code-runtime-js-2.42.0-rc.1_build5-arm64',
	);
});

test('registers the runtime under the name that the code daemon looks up', async () => {
	const registry = JSON.parse(await readFile(join(recipeDirectory, 'runtimes.json'), 'utf8'));
	assert.deepEqual(Object.keys(registry), ['n8n-js']);
});

test('builds the volume for the target architecture from the runtime build output', async (t) => {
	const directory = await createTemporaryDirectory(t);
	const calls = [];
	await recipe.stage({
		directory,
		inputDirectory: '/runtime-dist',
		version: '3.7.0',
		architecture: 'arm64',
		run: async (command, args) => calls.push([command, ...args]),
	});
	assert.deepEqual(calls, [
		[
			'docker',
			'buildx',
			'build',
			'--platform',
			'linux/arm64',
			'--target',
			'volume',
			'--build-context',
			'runtime=/runtime-dist',
			'--output',
			`type=local,dest=${directory}`,
			recipeDirectory,
		],
	]);
	assert.equal(await readManifest(directory), '{"schemaVersion":1,"n8nVersion":"3.7.0"}\n');
});

test('stages a different manifest for each version', async (t) => {
	const first = await readManifest(await stageVolume(t, '3.7.0'));
	const second = await readManifest(await stageVolume(t, '3.7.1'));
	assert.notEqual(first, second);
});

for (const [description, manifest] of [
	['no manifest', undefined],
	['a manifest of another version', '{"schemaVersion":1,"n8nVersion":"3.7.1"}'],
]) {
	test(`rejects ${description} before the smoke test`, async (t) => {
		const directory = await createTemporaryDirectory(t);
		if (manifest) await writeFile(join(directory, manifestName), manifest);
		await assert.rejects(
			recipe.smokeTest({
				directory,
				version: '3.7.0',
				architecture: 'amd64',
				run: () => assert.fail('Cannot smoke test a volume of another version'),
			}),
			manifest ? /Code runtime version 3\.7\.1 does not match 3\.7\.0/ : /ENOENT/,
		);
	});
}

test('smoke tests a volume that holds the manifest of its version', async (t) => {
	const directory = await stageVolume(t, '3.7.0');
	const calls = [];
	await recipe.smokeTest({
		directory,
		version: '3.7.0',
		architecture: 'amd64',
		run: async (command, args) => calls.push([command, ...args]),
	});
	assert.equal(calls.length, 1);
	assert.ok(calls[0].includes(`extracted-volume=${directory}`));
});

for (const [description, inputs] of [
	['no build output', {}],
	[
		'a release image',
		{ inputDirectory: '/runtime-dist', sourceImage: `ghcr.io/n8n-io/n8n@sha256:${'a'.repeat(64)}` },
	],
]) {
	test(`rejects ${description} before running Docker`, async () => {
		await assert.rejects(
			recipe.stage({
				directory: '/stage',
				architecture: 'amd64',
				run: () => assert.fail('Cannot build a volume from these inputs'),
				...inputs,
			}),
			/needs the build output of @n8n\/code-runtime-js/,
		);
	});
}

test('ships the Node.js version that n8n runs on', async () => {
	const bakeFile = await readFile(join(repositoryRoot, 'docker/docker-bake.hcl'), 'utf8');
	const dockerfile = await readFile(join(recipeDirectory, 'Dockerfile'), 'utf8');
	const n8nNodeVersion = /^variable "NODE_VERSION" \{ default = "([^"]+)" \}$/m.exec(bakeFile)?.[1];
	const volumeNodeVersion = /^FROM node:([^-]+)-bookworm-slim@sha256:[a-f0-9]{64} AS node$/m.exec(
		dockerfile,
	)?.[1];
	assert.ok(n8nNodeVersion, 'Cannot read NODE_VERSION in docker/docker-bake.hcl');
	assert.equal(
		volumeNodeVersion,
		n8nNodeVersion,
		'Pin the node image of the Dockerfile to NODE_VERSION of docker/docker-bake.hcl, with the digest of its multi-arch index',
	);
});
