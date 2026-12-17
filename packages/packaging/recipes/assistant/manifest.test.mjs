import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import recipe from './index.mjs';

test('keeps the AMD64 asset name and gives ARM64 a distinct name', () => {
	assert.equal(recipe.name('3.5.0', 'amd64'), 'n8n-assistant-3.5.0');
	assert.equal(recipe.name('3.5.0', 'arm64'), 'n8n-assistant-3.5.0-linux-arm64');
});

for (const [description, changes, expected, includeSdkManifest = true] of [
	['a different n8n version', { n8nVersion: '3.5.1' }, /does not match 3\.5\.0/],
	['a missing workspace hash', { workspaceFilesHash: undefined }, /manifest does not match/],
	['a missing SDK bundle manifest', {}, /manifest does not match/, false],
]) {
	test(`Assistant smoke test rejects a manifest with ${description}`, async (t) => {
		const directory = await mkdtemp(join(tmpdir(), 'n8n-assistant-manifest-'));
		t.after(() => rm(directory, { recursive: true, force: true }));
		const packageJson = '{}';
		await mkdir(join(directory, 'knowledge-base'));
		if (includeSdkManifest) {
			await mkdir(join(directory, '.n8n-packages'));
			await writeFile(
				join(directory, '.n8n-packages/manifest.json'),
				JSON.stringify({
					schemaVersion: 1,
					packages: [
						{ packageName: '@n8n/workflow-sdk', filename: 'sdk.tgz', sha256: 'a'.repeat(64) },
					],
				}),
			);
		}
		await writeFile(join(directory, 'package.json'), packageJson);
		await writeFile(
			join(directory, 'knowledge-base/.manifest.json'),
			'{"contentHash":"knowledge"}',
		);
		await writeFile(
			join(directory, '.assistant-bundle-manifest.json'),
			JSON.stringify({
				schemaVersion: 1,
				n8nVersion: '3.5.0',
				workspaceFilesHash: '0123456789ab',
				packageJsonSha256: createHash('sha256').update(packageJson).digest('hex'),
				knowledgeBaseHash: 'knowledge',
				...changes,
			}),
		);
		await assert.rejects(
			recipe.smokeTest({
				directory,
				version: '3.5.0',
				run: () => assert.fail('Cannot smoke test an invalid manifest'),
			}),
			expected,
		);
	});
}
