import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, posix } from 'node:path';

const instanceAiRequire = createRequire(
	new URL('../../../@n8n/instance-ai/package.json', import.meta.url),
);
const { PORTABLE_WORKSPACE_ROOT } = instanceAiRequire('@n8n/agents/sandbox');
const { buildKnowledgeBaseWorkspaceBundle } = instanceAiRequire(
	'./dist/knowledge-base/materialize-knowledge-base',
);
const { BUILD_MJS, PACKAGE_JSON } = instanceAiRequire('./dist/workspace/sandbox-setup');
const { TSCONFIG_JSON, WORKFLOW_DIAGNOSTICS_FILENAME, loadWorkflowDiagnosticsWorker } =
	instanceAiRequire('./dist/workspace/sandbox-typescript');

async function main(directory) {
	if (!directory) {
		throw new Error('Pass an output directory');
	}

	const { files, contentHash } = await buildKnowledgeBaseWorkspaceBundle({
		root: PORTABLE_WORKSPACE_ROOT,
		logger: console,
	});

	const workspaceFiles = new Map([
		...files,
		[posix.join(PORTABLE_WORKSPACE_ROOT, 'package.json'), PACKAGE_JSON],
		[posix.join(PORTABLE_WORKSPACE_ROOT, 'tsconfig.json'), TSCONFIG_JSON],
		[posix.join(PORTABLE_WORKSPACE_ROOT, 'build.mjs'), BUILD_MJS],
		[
			posix.join(PORTABLE_WORKSPACE_ROOT, WORKFLOW_DIAGNOSTICS_FILENAME),
			await loadWorkflowDiagnosticsWorker(),
		],
		[
			posix.join(PORTABLE_WORKSPACE_ROOT, '.assistant-bundle-manifest.json'),
			`${JSON.stringify({
				schemaVersion: 1,
				packageJsonSha256: createHash('sha256').update(PACKAGE_JSON).digest('hex'),
				knowledgeBaseHash: contentHash,
			})}\n`,
		],
	]);

	for (const [path, content] of workspaceFiles) {
		const destination = join(directory, posix.relative(PORTABLE_WORKSPACE_ROOT, path));
		await mkdir(dirname(destination), { recursive: true });
		await writeFile(destination, content);
	}
}

await main(process.argv[2]);
