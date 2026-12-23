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

	it('reads the files of the project and the files outside projects/, without manifest.json', async () => {
		await writeFiles({
			'manifest.json': '{}',
			'tags/urgent-t1/tag.json': '{"id":"t1"}',
			'projects/alpha-p1/project.json': '{"id":"p1"}',
			'projects/beta-p2/project.json': '{"id":"p2"}',
		});

		const files = await readProjectSliceFolder(packageFolder, 'p1', limits);

		expect(
			new Map([...files].map(([filePath, content]) => [filePath, content.toString()])),
		).toEqual(
			new Map([
				['tags/urgent-t1/tag.json', '{"id":"t1"}'],
				['projects/alpha-p1/project.json', '{"id":"p1"}'],
			]),
		);
	});

	it('checks the limits only on the slice', async () => {
		await writeFiles({
			'manifest.json': '{}',
			'projects/beta-p2/workflows/big-w2/workflow.json': 'x'.repeat(limits.maxEntryBytes + 1),
		});

		await expect(readProjectSliceFolder(packageFolder, 'p1', limits)).resolves.toHaveProperty(
			'size',
			0,
		);
		await expect(readProjectSliceFolder(packageFolder, 'p2', limits)).rejects.toThrow(
			'Package entry "projects/beta-p2/workflows/big-w2/workflow.json" exceeds the maximum allowed uncompressed size per entry',
		);
	});

	it('does not count a manifest.json against the limits, because the commit holds none', async () => {
		const projectFiles = Object.fromEntries(
			Array.from({ length: limits.maxEntries }, (_, index) => [
				`projects/alpha-p1/workflows/w${index}/workflow.json`,
				'{}',
			]),
		);
		await writeFiles({ ...projectFiles, 'manifest.json': 'x'.repeat(limits.maxEntryBytes + 1) });

		await expect(readProjectSliceFolder(packageFolder, 'p1', limits)).resolves.toHaveProperty(
			'size',
			limits.maxEntries,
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
