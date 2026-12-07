import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';

async function main(directory, sourceRoot = resolve(import.meta.dirname, '../../../..')) {
	if (!directory) {
		throw new Error('Pass an output directory');
	}
	const instanceAiRequire = createRequire(
		resolve(sourceRoot, 'packages/@n8n/instance-ai/package.json'),
	);
	const { PORTABLE_WORKSPACE_ROOT } = instanceAiRequire('@n8n/agents/sandbox');
	const { buildKnowledgeBaseWorkspaceBundle } = instanceAiRequire(
		'./dist/knowledge-base/materialize-knowledge-base',
	);
	const { computeWorkspaceContentHash } = instanceAiRequire(
		'./dist/workspace/compute-workspace-content-hash',
	);
	const { BUILD_MJS, PACKAGE_JSON } = instanceAiRequire('./dist/workspace/sandbox-setup');
	const { TSCONFIG_JSON, WORKFLOW_DIAGNOSTICS_FILENAME, loadWorkflowDiagnosticsWorker } =
		instanceAiRequire('./dist/workspace/sandbox-typescript');

	const { version: n8nVersion } = JSON.parse(
		await readFile(resolve(sourceRoot, 'packages/cli/package.json'), 'utf8'),
	);
	const { files, contentHash } = await buildKnowledgeBaseWorkspaceBundle({
		root: PORTABLE_WORKSPACE_ROOT,
		logger: console,
	});

	const workspaceFiles = new Map([
		['package.json', PACKAGE_JSON],
		['tsconfig.json', TSCONFIG_JSON],
		['build.mjs', BUILD_MJS],
		[WORKFLOW_DIAGNOSTICS_FILENAME, await loadWorkflowDiagnosticsWorker()],
	]);
	const stagedFiles = [
		...Array.from(files, ([path, content]) => [
			posix.relative(PORTABLE_WORKSPACE_ROOT, path),
			content,
		]),
		...workspaceFiles,
		[
			'.assistant-bundle-manifest.json',
			`${JSON.stringify({
				schemaVersion: 1,
				n8nVersion,
				workspaceFilesHash: computeWorkspaceContentHash(workspaceFiles),
				packageJsonSha256: createHash('sha256').update(PACKAGE_JSON).digest('hex'),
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

await main(process.argv[2], process.argv[3]);
