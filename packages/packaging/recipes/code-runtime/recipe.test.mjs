import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import recipe from './index.mjs';

const recipeDirectory = import.meta.dirname;
const repositoryRoot = join(recipeDirectory, '../../../..');

test('names the volume as the runtime volume contract says', () => {
	assert.equal(recipe.name('3.6.0', 'amd64'), 'code-runtime-n8n-js-3.6.0-amd64');
	assert.equal(
		recipe.name('2.42.0-RC.1+build5', 'arm64'),
		'code-runtime-n8n-js-2.42.0-rc.1_build5-arm64',
	);
});

test('registers the runtime under the name that the code daemon looks up', async () => {
	const registry = JSON.parse(await readFile(join(recipeDirectory, 'runtimes.json'), 'utf8'));
	assert.deepEqual(Object.keys(registry), ['n8n-js']);
});

test('builds the volume for the target architecture from the runtime build output', async () => {
	const calls = [];
	await recipe.stage({
		directory: '/stage',
		inputDirectory: '/runtime-dist',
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
			'type=local,dest=/stage',
			recipeDirectory,
		],
	]);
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
