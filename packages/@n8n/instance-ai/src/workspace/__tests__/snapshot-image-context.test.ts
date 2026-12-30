import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { stageWorkspaceFilesForImage } from '../snapshot-image-context';

const WORKSPACE_ROOT = '/home/daytona/workspace';

describe('snapshot-image-context', () => {
	let tempDirs: string[] = [];

	afterEach(async () => {
		await Promise.all(
			tempDirs.map(async (dir) => {
				await rm(dir, { recursive: true, force: true });
			}),
		);
		tempDirs = [];
	});

	it('writes nested workspace files under the staging directory', async () => {
		const files = new Map<string, string | Buffer>([
			[`${WORKSPACE_ROOT}/skills/demo/SKILL.md`, '# Demo'],
			[`${WORKSPACE_ROOT}/knowledge-base/best-practices/scheduling.md`, '# Schedule'],
			[`${WORKSPACE_ROOT}/.n8n-packages/sdk.tgz`, Buffer.from([0, 1, 2, 255])],
		]);

		const { stagingDir } = await stageWorkspaceFilesForImage(files, WORKSPACE_ROOT);
		tempDirs.push(stagingDir);

		await expect(readFile(join(stagingDir, 'skills/demo/SKILL.md'), 'utf-8')).resolves.toBe(
			'# Demo',
		);
		await expect(
			readFile(join(stagingDir, 'knowledge-base/best-practices/scheduling.md'), 'utf-8'),
		).resolves.toBe('# Schedule');
		await expect(readFile(join(stagingDir, '.n8n-packages/sdk.tgz'))).resolves.toEqual(
			Buffer.from([0, 1, 2, 255]),
		);
	});

	it('stages changed tarball bytes without overwriting the previous image context', async () => {
		const tarballPath = '.n8n-packages/sdk-1.0.0.tgz';
		const files = (byte: number) =>
			new Map<string, string | Buffer>([
				[
					`${WORKSPACE_ROOT}/package.json`,
					'{"dependencies":{"sdk":"file:.n8n-packages/sdk-1.0.0.tgz"}}',
				],
				[`${WORKSPACE_ROOT}/${tarballPath}`, Buffer.from([byte])],
			]);

		const first = await stageWorkspaceFilesForImage(files(1), WORKSPACE_ROOT, '1.2.3');
		const second = await stageWorkspaceFilesForImage(files(2), WORKSPACE_ROOT, '1.2.3');
		tempDirs.push(first.stagingDir, second.stagingDir);

		expect(second.stagingDir).not.toBe(first.stagingDir);
		await expect(readFile(join(first.stagingDir, tarballPath))).resolves.toEqual(Buffer.from([1]));
		await expect(readFile(join(second.stagingDir, tarballPath))).resolves.toEqual(Buffer.from([2]));
	});

	it('serves concurrent stagings for the same cache key from a single directory', async () => {
		const cacheKey = 'cccccccccccc-dddddddddddd';
		const files = new Map([
			[`${WORKSPACE_ROOT}/package.json`, '{"name":"concurrent"}'],
			[`${WORKSPACE_ROOT}/skills/post-build-flow/SKILL.md`, '# Post build'],
			[`${WORKSPACE_ROOT}/knowledge-base/reference/example.md`, 'export const x = 1;'],
		]);

		const results = await Promise.all(
			Array.from(
				{ length: 8 },
				async () => await stageWorkspaceFilesForImage(files, WORKSPACE_ROOT, cacheKey),
			),
		);
		tempDirs.push(results[0].stagingDir);

		// All callers share one directory and every file is intact — no rm clobbered a write.
		for (const result of results) {
			expect(result.stagingDir).toBe(results[0].stagingDir);
		}
		await expect(
			readFile(join(results[0].stagingDir, 'skills/post-build-flow/SKILL.md'), 'utf-8'),
		).resolves.toBe('# Post build');
		await expect(
			readFile(join(results[0].stagingDir, 'knowledge-base/reference/example.md'), 'utf-8'),
		).resolves.toBe('export const x = 1;');
	});

	it('throws when a file path is outside the workspace root', async () => {
		const files = new Map([['/tmp/outside.txt', 'nope']]);

		await expect(stageWorkspaceFilesForImage(files, WORKSPACE_ROOT)).rejects.toThrow(
			'is not under workspace root',
		);
	});

	it('creates a unique temp directory when no cache key is provided', async () => {
		const files = new Map([[`${WORKSPACE_ROOT}/tsconfig.json`, '{}']]);

		const first = await stageWorkspaceFilesForImage(files, WORKSPACE_ROOT);
		const second = await stageWorkspaceFilesForImage(files, WORKSPACE_ROOT);
		tempDirs.push(first.stagingDir, second.stagingDir);

		expect(first.stagingDir).not.toBe(second.stagingDir);
		expect(first.stagingDir).toContain('n8n-snapshot-context-temp-');
		expect(first.stagingDir.startsWith(tmpdir())).toBe(true);
	});
});
