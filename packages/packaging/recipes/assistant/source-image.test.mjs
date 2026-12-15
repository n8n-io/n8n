import assert from 'node:assert/strict';
import { test } from 'node:test';

import recipe from './index.mjs';

const image = `ghcr.io/n8n-io/n8n@sha256:${'a'.repeat(64)}`;

test('stages inputs from the release image for the target architecture', async () => {
	const calls = [];
	await recipe.stage({
		directory: '/stage',
		architecture: 'arm64',
		sourceImage: image,
		run: async (command, args) => {
			assert.equal(command, 'docker');
			calls.push(args);
		},
	});
	assert.equal(calls.length, 2);
	const [stage, install] = calls;
	assert.ok(stage.includes('linux/arm64'));
	assert.ok(stage.includes('volume-input'));
	assert.ok(stage.includes(`n8n-runtime=docker-image://${image}`));
	const exportedInputs = stage[stage.indexOf('--output') + 1].split('dest=')[1];
	assert.ok(install.includes(`workspace=${exportedInputs}`));
	assert.ok(install.includes('linux/arm64'));
});

test('rejects a mutable image tag or ambiguous inputs before running Docker', async () => {
	const context = {
		directory: '/stage',
		architecture: 'amd64',
		run: () => assert.fail('Cannot stage from an invalid source'),
	};
	await assert.rejects(
		recipe.stage({ ...context, sourceImage: 'ghcr.io/n8n-io/n8n:3.5.0' }),
		/must be pinned by digest/,
	);
	await assert.rejects(
		recipe.stage({ ...context, sourceImage: image, inputDirectory: '/inputs' }),
		/either staged inputs or a release image/,
	);
});
