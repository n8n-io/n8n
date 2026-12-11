import assert from 'node:assert/strict';
import {
	chmod,
	link,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	symlink,
	truncate,
	utimes,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';

import { packVolume } from './pack-volume.mjs';
import { validateVolume } from './validate-volume.mjs';

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), 'volume-test-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	return { version: '1.2.3', outputDirectory: root };
}

test('passes the selected architecture through the recipe', async (t) => {
	const result = await packVolume(
		{
			name: (version, architecture) => `fixture-${version}-${architecture}`,
			async stage({ architecture }) {
				assert.equal(architecture, 'arm64');
			},
			async smokeTest({ architecture }) {
				assert.equal(architecture, 'arm64');
			},
		},
		{ ...(await fixture(t)), architecture: 'arm64' },
	);
	assert.equal(result.name, 'fixture-1.2.3-arm64');
});

test('archives a recipe reproducibly and smoke tests the extracted layout', async (t) => {
	const options = await fixture(t);
	const recipe = {
		name: (version) => `fixture-${version}`,
		async stage({ directory, version }) {
			const content = join(directory, 'subdir', 'version');
			await mkdir(join(directory, 'subdir'));
			await writeFile(content, version);
			await chmod(content, 0o755);
			await link(content, join(directory, 'other'));
			await symlink('subdir/version', join(directory, 'version'));
		},
		async smokeTest({ directory, version }) {
			assert.equal(await readFile(join(directory, 'version'), 'utf8'), version);
			const content = await stat(join(directory, 'subdir', 'version'));
			const other = await stat(join(directory, 'other'));
			assert.notEqual(content.ino, other.ino);
			assert.equal(content.mode & 0o111, 0o111);
			assert.equal(content.mtimeMs, 0);
		},
	};
	const first = await packVolume(recipe, options);
	const second = await packVolume(
		{
			...recipe,
			async stage(context) {
				await recipe.stage(context);
				await utimes(join(context.directory, 'other'), 1000, 2000);
			},
		},
		{ ...options, outputDirectory: join(options.outputDirectory, 'retry') },
	);
	assert.equal(first.sha256, second.sha256);
	await assert.rejects(packVolume(recipe, options), { code: 'EEXIST' });
});

test('stores a sparse input as a regular tar entry', async (t) => {
	const size = 1024 * 1024;
	const result = await packVolume(
		{
			name: () => 'fixture',
			async stage({ directory }) {
				const path = join(directory, 'file');
				await writeFile(path, 'start');
				await truncate(path, size);
			},
			async smokeTest({ directory }) {
				assert.equal((await stat(join(directory, 'file'))).size, size);
			},
		},
		await fixture(t),
	);
	const headerSize = 512;
	const typeFlagOffset = 156;
	const header = gunzipSync(await readFile(result.path)).subarray(headerSize, 2 * headerSize);
	assert.equal(header.toString('ascii', 0, 6), './file');
	assert.equal(header.toString('ascii', typeFlagOffset, typeFlagOffset + 1), '0');
});

test('counts holes and each hard-linked copy towards the logical size limit', async (t) => {
	const { outputDirectory } = await fixture(t);
	const path = join(outputDirectory, 'file');
	await writeFile(path, 'start');
	await truncate(path, 4 * 1024 ** 3 + 1);
	await link(path, join(outputDirectory, 'copy'));
	await assert.rejects(validateVolume(outputDirectory), /8 GiB total logical file size limit/);
});

for (const [description, stage, error] of [
	[
		'an absolute symlink',
		async ({ directory }) => symlink(directory, join(directory, 'link')),
		/Symlink leaves the bundle/,
	],
	[
		'an escaping symlink',
		async ({ directory }) => symlink('..', join(directory, 'link')),
		/Symlink leaves the bundle/,
	],
	[
		'a FIFO',
		async ({ directory, run }) => run('mkfifo', [join(directory, 'fifo')]),
		/Unsupported file type/,
	],
]) {
	test(`rejects ${description} before the smoke test`, async (t) => {
		await assert.rejects(
			packVolume(
				{
					name: () => 'fixture',
					stage,
					smokeTest: () => assert.fail('Cannot smoke test an invalid archive'),
				},
				await fixture(t),
			),
			error,
		);
	});
}

test('does not publish an archive if its smoke test fails', async (t) => {
	const options = await fixture(t);
	await assert.rejects(
		packVolume(
			{
				name: () => 'fixture',
				stage: async () => {},
				smokeTest: async () => {
					throw new Error('smoke test failed');
				},
			},
			options,
		),
		/smoke test failed/,
	);
	await assert.rejects(stat(join(options.outputDirectory, 'fixture.tar.gz')), { code: 'ENOENT' });
});
