import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { runtime: { type: 'boolean' } },
});

async function main(directory, sourceRoot = resolve(import.meta.dirname, '../../../..')) {
	if (!directory) {
		throw new Error('Pass an output directory');
	}
	const instanceAiRequire = createRequire(
		await realpath(
			resolve(
				sourceRoot,
				values.runtime
					? 'node_modules/@n8n/instance-ai/package.json'
					: 'packages/@n8n/instance-ai/package.json',
			),
		),
	);
	const { PORTABLE_WORKSPACE_ROOT } = instanceAiRequire('@n8n/agents/sandbox');
	const { buildKnowledgeBaseWorkspaceBundle } = instanceAiRequire(
		'./dist/knowledge-base/materialize-knowledge-base',
	);
	const { computeWorkspaceContentHash } = instanceAiRequire(
		'./dist/workspace/compute-workspace-content-hash',
	);
	const { BUILD_MJS, buildSnapshotPackageJson } = instanceAiRequire(
		'./dist/workspace/sandbox-setup',
	);
	const { TSCONFIG_JSON, WORKFLOW_DIAGNOSTICS_FILENAME, loadWorkflowDiagnosticsWorker } =
		instanceAiRequire('./dist/workspace/sandbox-typescript');
	const { loadWorkspaceSdkBundle, WORKSPACE_SDK_BUNDLE_MANIFEST_PATH } = instanceAiRequire(
		'./dist/workspace/workspace-sdk-bundle',
	);

	const { version: n8nVersion } = JSON.parse(
		await readFile(
			resolve(sourceRoot, values.runtime ? 'package.json' : 'packages/cli/package.json'),
			'utf8',
		),
	);
	const { files, contentHash } = await buildKnowledgeBaseWorkspaceBundle({
		root: PORTABLE_WORKSPACE_ROOT,
		logger: console,
	});
	const sdkBundle = await loadWorkspaceSdkBundle(console);
	const packageJson = buildSnapshotPackageJson(sdkBundle.packages);

	const workspaceFiles = new Map([
		['package.json', packageJson],
		['tsconfig.json', TSCONFIG_JSON],
		['build.mjs', BUILD_MJS],
		[WORKFLOW_DIAGNOSTICS_FILENAME, await loadWorkflowDiagnosticsWorker()],
		[WORKSPACE_SDK_BUNDLE_MANIFEST_PATH, sdkBundle.manifestJson],
	]);
	const stagedFiles = [
		...Array.from(files, ([path, content]) => [
			posix.relative(PORTABLE_WORKSPACE_ROOT, path),
			content,
		]),
		...Array.from(sdkBundle.files).filter(([path]) => path !== WORKSPACE_SDK_BUNDLE_MANIFEST_PATH),
		...workspaceFiles,
		[
			'.assistant-bundle-manifest.json',
			`${JSON.stringify({
				schemaVersion: 1,
				n8nVersion,
				workspaceFilesHash: computeWorkspaceContentHash(workspaceFiles),
				packageJsonSha256: createHash('sha256').update(packageJson).digest('hex'),
				knowledgeBaseHash: contentHash,
			})}\n`,
		],
	];

	for (const [path, content] of stagedFiles) {
		const destination = join(directory, path);
		await mkdir(dirname(destination), { recursive: true });
		await writeFile(destination, content);
	}
}

await main(positionals[0], positionals[1]);
