const { packSnapshotWorkspacePackages } = vi.hoisted(() => ({
	packSnapshotWorkspacePackages: vi.fn(),
}));

vi.mock('../pack-workspace-sdk', async (importOriginal) => ({
	...(await importOriginal<typeof import('../pack-workspace-sdk')>()),
	packSnapshotWorkspacePackages,
}));

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Logger } from '../../logger';
import {
	buildWorkspaceSdkBundle,
	loadWorkspaceSdkBundle,
	WORKSPACE_SDK_BUNDLE_DIR,
	WORKSPACE_SDK_BUNDLE_MANIFEST_FILENAME,
} from '../workspace-sdk-bundle';

const NOOP_LOGGER: Logger = {
	info: () => {},
	warn: () => {},
	error: () => {},
	debug: () => {},
};

describe('workspace-sdk-bundle', () => {
	let tempDirs: string[] = [];

	afterEach(async () => {
		packSnapshotWorkspacePackages.mockReset();
		await Promise.all(tempDirs.map(async (dir) => await rm(dir, { recursive: true, force: true })));
		tempDirs = [];
	});

	it('loads a pre-packed bundle from disk without invoking the packer', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'n8n-sdk-bundle-'));
		tempDirs.push(dir);
		const bundleDir = join(dir, WORKSPACE_SDK_BUNDLE_DIR);
		await mkdir(bundleDir, { recursive: true });

		const built = buildWorkspaceSdkBundle([
			{
				packageName: '@n8n/workflow-sdk',
				filename: 'n8n-workflow-sdk-1.6.0.tgz',
				tarball: Buffer.from([1, 2, 3]),
			},
			{
				packageName: '@n8n/constants',
				filename: 'n8n-constants-1.5.0.tgz',
				tarball: Buffer.from([4, 5, 6]),
			},
		]);
		for (const [relativePath, content] of built.files) {
			await writeFile(join(dir, relativePath), content);
		}

		const loaded = await loadWorkspaceSdkBundle(NOOP_LOGGER, bundleDir);

		expect(packSnapshotWorkspacePackages).not.toHaveBeenCalled();
		expect(loaded.packages.map((pkg) => pkg.packageName)).toEqual([
			'@n8n/constants',
			'@n8n/workflow-sdk',
		]);
		expect(loaded.packages[0]?.tarball).toEqual(Buffer.from([4, 5, 6]));
		expect(loaded.manifestJson).toBe(built.manifestJson);
	});

	it('rejects a pre-packed tarball whose bytes do not match the manifest digest', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'n8n-sdk-bundle-'));
		tempDirs.push(dir);
		const bundleDir = join(dir, WORKSPACE_SDK_BUNDLE_DIR);
		await mkdir(bundleDir, { recursive: true });

		const built = buildWorkspaceSdkBundle([
			{
				packageName: '@n8n/workflow-sdk',
				filename: 'n8n-workflow-sdk-1.6.0.tgz',
				tarball: Buffer.from([1, 2, 3]),
			},
		]);
		for (const [relativePath, content] of built.files) {
			await writeFile(join(dir, relativePath), content);
		}
		await writeFile(join(bundleDir, 'n8n-workflow-sdk-1.6.0.tgz'), Buffer.from([9, 9, 9]));

		await expect(loadWorkspaceSdkBundle(NOOP_LOGGER, bundleDir)).rejects.toThrow('digest mismatch');
	});

	it('rejects a manifest entry with a path-traversal filename', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'n8n-sdk-bundle-'));
		tempDirs.push(dir);
		await writeFile(
			join(dir, WORKSPACE_SDK_BUNDLE_MANIFEST_FILENAME),
			JSON.stringify({
				schemaVersion: 1,
				packages: [
					{
						packageName: '@n8n/workflow-sdk',
						filename: '../escape.tgz',
						sha256: 'a'.repeat(64),
					},
				],
			}),
		);

		await expect(loadWorkspaceSdkBundle(NOOP_LOGGER, dir)).rejects.toThrow(
			'Invalid workspace SDK bundle manifest',
		);
	});

	it('packs from the workspace checkout when no pre-packed bundle directory exists', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'n8n-sdk-bundle-missing-'));
		tempDirs.push(dir);
		packSnapshotWorkspacePackages.mockResolvedValue([
			{
				packageName: '@n8n/workflow-sdk',
				filename: 'n8n-workflow-sdk-1.6.0.tgz',
				packagePath: '/repo/packages/@n8n/workflow-sdk',
				tarball: Buffer.from([7, 8, 9]),
				version: '1.6.0',
			},
		]);

		const missingDir = join(dir, 'absent');
		const first = await loadWorkspaceSdkBundle(NOOP_LOGGER, missingDir);
		const second = await loadWorkspaceSdkBundle(NOOP_LOGGER, missingDir);

		expect(packSnapshotWorkspacePackages).toHaveBeenCalledTimes(1);
		expect(packSnapshotWorkspacePackages).toHaveBeenCalledWith(NOOP_LOGGER);
		expect(second).toBe(first);
		expect(first.packages).toHaveLength(1);
		expect(first.packages[0]?.tarball).toEqual(Buffer.from([7, 8, 9]));
	});
});
