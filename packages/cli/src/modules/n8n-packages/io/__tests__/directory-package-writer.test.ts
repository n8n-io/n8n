import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DirectoryPackageWriter } from '../directory/directory-package-writer';

describe('DirectoryPackageWriter', () => {
	let targetDir: string;

	beforeEach(async () => {
		targetDir = await mkdtemp(path.join(tmpdir(), 'n8n-dir-writer-'));
	});

	afterEach(async () => {
		await rm(targetDir, { recursive: true, force: true });
	});

	it('writes files and directories directly to disk', async () => {
		const writer = new DirectoryPackageWriter(targetDir);

		await writer.writeFile('manifest.json', '{"packageFormatVersion":"1"}');
		await writer.writeDirectory('projects/alpha/workflows');
		await writer.writeFile('projects/alpha/workflows/wf/workflow.json', '{"id":"wf"}');

		expect(await readFile(path.join(targetDir, 'manifest.json'), 'utf-8')).toBe(
			'{"packageFormatVersion":"1"}',
		);
		expect(
			await readFile(path.join(targetDir, 'projects/alpha/workflows/wf/workflow.json'), 'utf-8'),
		).toBe('{"id":"wf"}');
		expect((await stat(path.join(targetDir, 'projects/alpha/workflows'))).isDirectory()).toBe(true);
	});

	it('refuses to write outside the target directory', async () => {
		const writer = new DirectoryPackageWriter(targetDir);
		await expect(writer.writeFile('../escape.json', '{}')).rejects.toThrow(/outside the target/);
	});
});
