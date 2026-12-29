import { isRecord } from '@n8n/utils/is-record';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import type { Logger } from '../logger';
import { packSnapshotWorkspacePackages, type WorkspacePackageTarball } from './pack-workspace-sdk';

export const WORKSPACE_SDK_BUNDLE_DIR = '.n8n-packages';
export const WORKSPACE_SDK_BUNDLE_MANIFEST_FILENAME = 'manifest.json';
export const WORKSPACE_SDK_BUNDLE_MANIFEST_PATH = `${WORKSPACE_SDK_BUNDLE_DIR}/${WORKSPACE_SDK_BUNDLE_MANIFEST_FILENAME}`;
export const INSTANCE_AI_SDK_BUNDLE_DIR = resolve(__dirname, '..', '..', WORKSPACE_SDK_BUNDLE_DIR);

export interface WorkspaceSdkBundlePackage {
	packageName: string;
	filename: string;
	sha256: string;
	tarball: Buffer;
}

export interface WorkspaceSdkBundle {
	packages: readonly WorkspaceSdkBundlePackage[];
	manifestJson: string;
	files: ReadonlyMap<string, Buffer | string>;
}

interface WorkspaceSdkBundleManifestEntry {
	packageName: string;
	filename: string;
	sha256: string;
}

interface WorkspaceSdkBundleManifest {
	schemaVersion: 1;
	packages: WorkspaceSdkBundleManifestEntry[];
}

function sha256Hex(content: Buffer | string): string {
	return createHash('sha256').update(content).digest('hex');
}

function isErrnoWithCode(error: unknown, code: string): boolean {
	return isRecord(error) && error.code === code;
}

function isValidManifestEntry(value: unknown): value is WorkspaceSdkBundleManifestEntry {
	if (!isRecord(value)) return false;
	return (
		typeof value.packageName === 'string' &&
		value.packageName.length > 0 &&
		typeof value.filename === 'string' &&
		value.filename.length > 0 &&
		basename(value.filename) === value.filename &&
		typeof value.sha256 === 'string' &&
		/^[a-f0-9]{64}$/.test(value.sha256)
	);
}

function parseManifest(raw: string): WorkspaceSdkBundleManifest {
	const parsed: unknown = JSON.parse(raw);
	if (
		typeof parsed !== 'object' ||
		parsed === null ||
		!('schemaVersion' in parsed) ||
		parsed.schemaVersion !== 1 ||
		!('packages' in parsed) ||
		!Array.isArray(parsed.packages) ||
		parsed.packages.length === 0 ||
		!parsed.packages.every(isValidManifestEntry)
	) {
		throw new Error('Invalid workspace SDK bundle manifest');
	}
	return { schemaVersion: 1, packages: parsed.packages };
}

export function buildWorkspaceSdkBundle(
	packages: ReadonlyArray<Pick<WorkspacePackageTarball, 'filename' | 'packageName' | 'tarball'>>,
): WorkspaceSdkBundle {
	const files = new Map<string, Buffer | string>();
	const sorted = [...packages].sort((a, b) => a.packageName.localeCompare(b.packageName));
	const bundlePackages: WorkspaceSdkBundlePackage[] = sorted.map(
		({ filename, packageName, tarball }) => {
			if (basename(filename) !== filename) {
				throw new Error(`Invalid workspace SDK tarball filename: ${filename}`);
			}
			const sha256 = sha256Hex(tarball);
			files.set(`${WORKSPACE_SDK_BUNDLE_DIR}/${filename}`, tarball);
			return { packageName, filename, sha256, tarball };
		},
	);
	const manifest: WorkspaceSdkBundleManifest = {
		schemaVersion: 1,
		packages: bundlePackages.map(({ packageName, filename, sha256 }) => ({
			packageName,
			filename,
			sha256,
		})),
	};
	const manifestJson = `${JSON.stringify(manifest)}\n`;
	files.set(WORKSPACE_SDK_BUNDLE_MANIFEST_PATH, manifestJson);
	return { packages: bundlePackages, manifestJson, files };
}

export function buildWorkspaceSdkBundleFiles(
	packages: ReadonlyArray<Pick<WorkspacePackageTarball, 'filename' | 'packageName' | 'tarball'>>,
): Map<string, Buffer | string> {
	return new Map(buildWorkspaceSdkBundle(packages).files);
}

const bundleCacheByDir = new Map<string, Promise<WorkspaceSdkBundle>>();

export async function loadWorkspaceSdkBundle(
	logger: Logger,
	bundleDir = INSTANCE_AI_SDK_BUNDLE_DIR,
): Promise<WorkspaceSdkBundle> {
	const cached = bundleCacheByDir.get(bundleDir);
	if (cached) return await cached;

	const pending = loadWorkspaceSdkBundleUncached(logger, bundleDir).catch((error: unknown) => {
		bundleCacheByDir.delete(bundleDir);
		throw error;
	});
	bundleCacheByDir.set(bundleDir, pending);
	return await pending;
}

async function loadWorkspaceSdkBundleUncached(
	logger: Logger,
	bundleDir: string,
): Promise<WorkspaceSdkBundle> {
	let rawManifest: string;
	try {
		rawManifest = await readFile(join(bundleDir, WORKSPACE_SDK_BUNDLE_MANIFEST_FILENAME), 'utf8');
	} catch (error) {
		if (isErrnoWithCode(error, 'ENOENT')) {
			const packed = await packSnapshotWorkspacePackages(logger);
			return buildWorkspaceSdkBundle(packed);
		}
		throw error;
	}

	const manifest = parseManifest(rawManifest);
	const files = new Map<string, Buffer | string>();
	const packages: WorkspaceSdkBundlePackage[] = [];
	for (const entry of manifest.packages) {
		const tarball = await readFile(join(bundleDir, entry.filename));
		const actualSha = sha256Hex(tarball);
		if (actualSha !== entry.sha256) {
			throw new Error(
				`Workspace SDK tarball ${entry.filename} digest mismatch (expected ${entry.sha256}, got ${actualSha})`,
			);
		}
		files.set(`${WORKSPACE_SDK_BUNDLE_DIR}/${entry.filename}`, tarball);
		packages.push({ ...entry, tarball });
	}
	files.set(WORKSPACE_SDK_BUNDLE_MANIFEST_PATH, rawManifest);
	return { packages, manifestJson: rawManifest, files };
}
