import { BadRequestError } from '@n8n/errors';

import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

import { commitFileSource, GitCommitPackageReader } from '../git-commit-package-reader';

const files = new Map([
	['manifest.json', Buffer.from(JSON.stringify({ packageFormatVersion: '1', projects: [] }))],
	['projects/alpha-p1/project.json', Buffer.from('{"id":"p1","name":"Alpha"}')],
]);

describe('commitFileSource', () => {
	it('lists and reads the files of the commit', async () => {
		const source = commitFileSource(files);

		expect(await source.listEntries()).toEqual(['manifest.json', 'projects/alpha-p1/project.json']);
		expect((await source.readFile('projects/alpha-p1/project.json')).toString()).toBe(
			'{"id":"p1","name":"Alpha"}',
		);
	});

	it('throws a BadRequestError for a file that the commit does not hold', async () => {
		await expect(commitFileSource(files).readFile('missing.json')).rejects.toThrow(BadRequestError);
	});
});

describe('GitCommitPackageReader', () => {
	it('returns the manifest that it was given, not the committed manifest.json', async () => {
		const derived: PackageManifest = {
			packageFormatVersion: '1',
			sourceN8nVersion: '1.0.0',
			sourceId: 'inst-1',
			projects: [{ id: 'p1', name: 'Alpha', target: 'projects/alpha-p1' }],
		};

		const reader = new GitCommitPackageReader(files, derived);

		expect(await reader.readManifest()).toBe(derived);
		expect(await reader.listEntries()).toEqual([...files.keys()]);
	});
});
