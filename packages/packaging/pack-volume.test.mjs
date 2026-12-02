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

import { packVolume } from './pack-volume.mjs';

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), 'volume-test-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	return { version: '1.2.3', outputDirectory: root };
}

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

for (const [description, stage] of [
	['an absolute symlink', async ({ directory }) => symlink(directory, join(directory, 'link'))],
	['an escaping symlink', async ({ directory }) => symlink('..', join(directory, 'link'))],
	[
		'a sparse file',
		async ({ directory }) => {
			const path = join(directory, 'file');
			await writeFile(path, 'start');
			await truncate(path, 1024 * 1024);
		},
	],
	['a FIFO', async ({ directory, run }) => run('mkfifo', [join(directory, 'fifo')])],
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
			/python3 failed/,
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
