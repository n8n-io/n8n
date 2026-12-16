import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readProjectSliceFolder } from '../project-slice-folder';

const limits = {
	maxEntries: 10,
	maxEntryBytes: 100,
	maxUncompressedBytes: 1000,
	maxPathLength: 200,
};

describe('readProjectSliceFolder', () => {
	let packageFolder: string;

	const writeFiles = async (files: Record<string, string>) => {
		for (const [filePath, content] of Object.entries(files)) {
			await mkdir(path.dirname(path.join(packageFolder, filePath)), { recursive: true });
			await writeFile(path.join(packageFolder, filePath), content);
		}
	};

	beforeEach(async () => {
		packageFolder = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-slice-'));
	});

	afterEach(async () => {
		await rm(packageFolder, { recursive: true, force: true });
	});

	it('reads the files of the project and the files outside projects/', async () => {
		await writeFiles({
			'manifest.json': '{}',
			'tags/urgent-t1/tag.json': '{"id":"t1"}',
			'projects/alpha-p1/project.json': '{"id":"p1"}',
			'projects/beta-p2/project.json': '{"id":"p2"}',
		});

		const { files } = await readProjectSliceFolder(packageFolder, 'p1', limits);

		expect(
			new Map([...files].map(([filePath, content]) => [filePath, content.toString()])),
		).toEqual(
			new Map([
				['manifest.json', '{}'],
				['tags/urgent-t1/tag.json', '{"id":"t1"}'],
				['projects/alpha-p1/project.json', '{"id":"p1"}'],
			]),
		);
	});

	it('names the credentials that the folder holds for other projects', async () => {
		await writeFiles({
			'manifest.json': '{}',
			'credentials/shared-c3/credential.json': '{"id":"c3"}',
			'projects/alpha-p1/credentials/own-c1/credential.json': '{"id":"c1"}',
			'projects/beta-p2/credentials/key-c2/credential.json': '{"id":"c2"}',
			'projects/beta-p2/workflows/sync-w2/workflow.json': '{"id":"w2"}',
		});

		const { outside } = await readProjectSliceFolder(packageFolder, 'p1', limits);

		expect(outside.credentialIds).toEqual(new Set(['c2']));
	});

	it('checks the limits only on the slice', async () => {
		await writeFiles({
			'manifest.json': '{}',
			'projects/beta-p2/workflows/big-w2/workflow.json': 'x'.repeat(limits.maxEntryBytes + 1),
		});

		await expect(readProjectSliceFolder(packageFolder, 'p1', limits)).resolves.toHaveProperty(
			'files.size',
			1,
		);
		await expect(readProjectSliceFolder(packageFolder, 'p2', limits)).rejects.toThrow(
			'Package entry "projects/beta-p2/workflows/big-w2/workflow.json" exceeds the maximum allowed uncompressed size per entry',
		);
	});

	it('refuses a symlink in the slice', async () => {
		await writeFiles({ 'manifest.json': '{}' });
		await mkdir(path.join(packageFolder, 'projects/alpha-p1'), { recursive: true });
		await symlink(
			path.join(packageFolder, 'manifest.json'),
			path.join(packageFolder, 'projects/alpha-p1/project.json'),
		);

		await expect(readProjectSliceFolder(packageFolder, 'p1', limits)).rejects.toThrow(
			'Package contains a disallowed entry type for "projects/alpha-p1/project.json"',
		);
	});
});
