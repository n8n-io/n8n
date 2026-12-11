/**
 * Sandbox Workspace Setup
 *
 * Handles first-time initialization of the sandbox workspace for the workflow
 * builder agent. Lazy and idempotent — checks for marker file before running.
 *
 * File I/O uses the workspace filesystem when available, with a sandbox command
 * fallback for providers that do not expose one.
 *
 * Workspace layout:
 *   <workspace-root>/
 *     package.json                    # @n8n/workflow-sdk dependency
 *     tsconfig.json                   # strict, noEmit, skipLibCheck
 *     node_modules/@n8n/workflow-sdk/ # full SDK with .d.ts types
 *     node-types/
 *       index.txt                     # searchable catalog: nodeType | displayName | description | version
 *       versions.json                 # default version per node type, read by build.mjs
 *     src/
 *       workflow.ts                   # agent writes main workflow here
 *     chunks/
 *       *.ts                          # reusable node/workflow modules
 *     knowledge-base/
 *       index.json                    # combined catalog of guides and references
 *       best-practices/
 *         index.json                  # technique guide catalog
 *         *.md                        # guide content per technique
 *       reference/
 *         index.json                  # reference file catalog
 *         *.md                        # SDK and node reference content
 */

import { getWorkspaceRoot } from '@n8n/agents/sandbox';
import {
	getDefaultNodeVersion,
	selectDefaultNodeDescription,
} from '@n8n/ai-utilities/node-catalog';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { createRequire } from 'node:module';

import type { Logger } from '../logger';
import type { InstanceAiContext, SearchableNodeDescription } from '../types';
import { computeWorkspaceContentHash } from './compute-workspace-content-hash';
import {
	isLinkWorkspaceSdkEnabled,
	packSandboxLinkedWorkspacePackages,
	type WorkspacePackageTarball,
} from './pack-workspace-sdk';
import type { VerifiedWorkspaceBundles } from './prebaked-workspace-bundle';
import {
	runInSandbox,
	readFileViaSandbox,
	escapeSingleQuotes,
	type SandboxWorkspace,
	writeFileViaSandbox,
} from './sandbox-fs';
import {
	loadWorkflowDiagnosticsWorker,
	SANDBOX_TYPESCRIPT_VERSION,
	TSCONFIG_JSON,
	WORKFLOW_DIAGNOSTICS_FILENAME,
} from './sandbox-typescript';
import { joinWorkspacePath } from './workspace-paths';
import { parseVersionedWorkspaceManifest } from './workspace-manifest';
import {
	loadWorkspaceSdkBundle,
	WORKSPACE_SDK_BUNDLE_DIR,
	WORKSPACE_SDK_BUNDLE_MANIFEST_PATH,
	type WorkspaceSdkBundle,
} from './workspace-sdk-bundle';
import {
	materializeKnowledgeBaseIntoWorkspace,
	SANDBOX_KNOWLEDGE_BASE_DIR,
} from '../knowledge-base/materialize-knowledge-base';
import { traceSandboxOperation, sandboxFileBytes } from '../tracing/sandbox-tracing';

export { TSCONFIG_JSON } from './sandbox-typescript';

const hostRequire = createRequire(__filename);

type SandboxWorkspaceSetupStep =
	| 'resolve-workspace-root'
	| 'read-initialization-marker'
	| 'list-node-types'
	| 'write-workspace-files'
	| 'copy-assistant-volume'
	| 'materialize-knowledge-base'
	| 'install-dependencies'
	| 'link-workspace-sdk'
	| 'write-initialization-marker';

export class SandboxWorkspaceSetupError extends Error {
	constructor(
		readonly step: SandboxWorkspaceSetupStep,
		readonly originalError: unknown,
	) {
		super(`Sandbox workspace setup failed during ${step}: ${getErrorMessage(originalError)}`);
		this.name = 'SandboxWorkspaceSetupError';
	}
}

async function setupStep<T>(step: SandboxWorkspaceSetupStep, action: () => Promise<T>): Promise<T> {
	try {
		return await traceSandboxOperation(step, {}, action);
	} catch (error) {
		throw new SandboxWorkspaceSetupError(step, error);
	}
}

/**
 * Resolve a dependency's installed version from the host's node_modules.
 * Falls back to `'*'` if the package is unresolvable (should only happen in
 * out-of-tree test setups — production always has these as real deps).
 */
function resolveHostDepVersion(name: string): string {
	try {
		const pkg = hostRequire(`${name}/package.json`) as { version?: string };
		return pkg.version ?? '*';
	} catch {
		return '*';
	}
}

/**
 * Flags shared by every `npm install` that runs inside a sandbox or a snapshot build.
 * `--no-audit` matters most: npm otherwise posts the whole tree to the registry's
 * advisories endpoint and blocks until it answers or its 300s fetch timeout expires,
 * so a slow registry turns a 10s install into minutes. Nobody reads the audit or
 * funding output in a sandbox.
 */
const NPM_INSTALL_BASE_FLAGS = '--ignore-scripts --no-audit --no-fund';

/**
 * Install from the warm npm cache and skip freshness checks. Correct only where the
 * cache was baked from the same pinned `PACKAGE_JSON`: the Daytona snapshot and the
 * snapshot bake that produces it.
 */
export const NPM_INSTALL_FLAGS = `${NPM_INSTALL_BASE_FLAGS} --prefer-offline`;

/**
 * Same flags, but revalidate registry metadata before resolving. A cache that predates
 * the pinned SDK version holds a packument without it, and `--prefer-offline` trusts
 * that stale packument and fails the install.
 */
export const NPM_INSTALL_FLAGS_REFRESH_METADATA = `${NPM_INSTALL_BASE_FLAGS} --prefer-online`;

/**
 * Pick install flags for the sandbox the workspace runs on. The two providers do not
 * offer the same cache guarantee:
 *
 *   - Daytona installs from a snapshot that `SnapshotManager` bakes per n8n version,
 *     running this same pinned `PACKAGE_JSON`. The cached packument therefore always
 *     resolves the pinned SDK version, so take the fast offline path.
 *   - n8n-sandbox installs against an image cache that can lag the pin, so refresh
 *     metadata up front rather than pay a failed install first.
 *
 * Unknown providers get the refresh path: it works against any cache and only costs
 * latency, while the offline path fails outright once the pin moves ahead.
 */
export function resolveNpmInstallFlags(workspace: SandboxWorkspace): string {
	return workspace.sandbox?.provider === 'daytona'
		? NPM_INSTALL_FLAGS
		: NPM_INSTALL_FLAGS_REFRESH_METADATA;
}

/**
 * Budget for the whole install step, every attempt together. A healthy install runs
 * in under a second and the sandbox gateway already cuts a single command at 30s, so
 * this is generous. It exists for the fault case: the sandbox terminates a command at
 * its own timeout and reports that as a non-zero exit code, so without a shared
 * deadline a timed-out first attempt would hand a second, equally long attempt to the
 * retry below.
 */
const INSTALL_STEP_BUDGET_MS = 120_000;

/**
 * Versions pinned from the host's installed packages. Pinning is load-bearing
 * for two reasons:
 *   1. `npm install '@n8n/workflow-sdk': '*'` inside the sandbox resolves to
 *      the dist-tag `latest`, which lags well behind the version the CLI was
 *      built against. Host-pinned versions keep the sandbox SDK in lock-step
 *      with the server that orchestrates it.
 *   2. Sandbox images are content-addressed by their Dockerfile bytes. When
 *      the SDK version bumps on a new release, PACKAGE_JSON changes, the
 *      `npm install` RUN layer's hash changes, and the sandbox service
 *      rebuilds the image. Floating `'*'` never changes the bytes, so stale
 *      images are reused indefinitely.
 *
 * When `N8N_INSTANCE_AI_SANDBOX_LINK_SDK=1` is set we deliberately fall
 * back to `latest` instead of the host version. The image's npm install
 * runs *before* the host SDK can be packed and uploaded, so a host version
 * that has not been published yet (e.g., a dev's freshly-bumped workspace
 * version) would otherwise fail the image build with `npm install` non-zero.
 * Both invariants above are intentionally relaxed in this mode: cache
 * stability is irrelevant for dev iteration, and the post-creation
 * `--force` install overrides whichever `latest` resolved to.
 */
const SANDBOX_SDK_VERSION = resolveSandboxSdkVersion();

function resolveSandboxSdkVersion(): string {
	const linkFlag = process.env.N8N_INSTANCE_AI_SANDBOX_LINK_SDK;
	if (linkFlag === '1' || linkFlag === 'true') return 'latest';
	return resolveHostDepVersion('@n8n/workflow-sdk');
}
const SANDBOX_TSX_VERSION = resolveHostDepVersion('tsx');

/**
 * Hard-coded to match the monorepo-wide `@types/node` catalog entry in
 * `pnpm-workspace.yaml`. `@types/node` isn't a direct dep of this package, so
 * `resolveHostDepVersion` wouldn't find it reliably; a fixed version also
 * keeps Dockerfile bytes stable and avoids the floating-`*` dist-tag problem
 * described above. Keep this in sync with the catalog entry on upgrades.
 */
const SANDBOX_TYPES_NODE_VERSION = '24.10.1';

function buildPackageJson(
	sdkSpecifier: string | null,
	additionalDependencies: Readonly<Record<string, string>> = {},
	overrides?: Readonly<Record<string, string>>,
): string {
	const dependencies: Record<string, string> = {
		tsx: SANDBOX_TSX_VERSION,
		typescript: SANDBOX_TYPESCRIPT_VERSION,
		...additionalDependencies,
	};
	if (sdkSpecifier) {
		dependencies['@n8n/workflow-sdk'] = sdkSpecifier;
	}

	return JSON.stringify(
		{
			name: 'sandbox-workspace',
			private: true,
			dependencies,
			devDependencies: {
				'@types/node': SANDBOX_TYPES_NODE_VERSION,
			},
			...(overrides ? { overrides } : {}),
		},
		null,
		2,
	);
}

export function buildSnapshotPackageJson(
	packages: ReadonlyArray<Pick<WorkspacePackageTarball, 'filename' | 'packageName'>>,
): string {
	const dependencies: Record<string, string> = {};
	for (const { filename, packageName } of [...packages].sort((a, b) =>
		a.packageName.localeCompare(b.packageName),
	)) {
		dependencies[packageName] = `file:${WORKSPACE_SDK_BUNDLE_DIR}/${filename}`;
	}

	return buildPackageJson(null, dependencies, dependencies);
}

/**
 * PACKAGE_JSON used for Dockerfile-baked images (Daytona / n8n-sandbox).
 *
 * Normal mode pins to the host SDK version. See `resolveHostDepVersion` for
 * why pinning matters.
 *
 * Linked-SDK mode intentionally omits @n8n/workflow-sdk from the baked image:
 * the host SDK may be ahead of npm on master, and the packed workspace tarball
 * is installed after sandbox creation.
 */
export const PACKAGE_JSON = buildPackageJson(
	isLinkWorkspaceSdkEnabled() ? null : SANDBOX_SDK_VERSION,
);

let linkedPackagesPromise: Promise<WorkspacePackageTarball[] | null> | null = null;

const MAX_INSTALL_OUTPUT_CHARS = 4000;

function tailOutput(output: string): string {
	const trimmed = output.trim();
	return trimmed.length > MAX_INSTALL_OUTPUT_CHARS
		? `…${trimmed.slice(-MAX_INSTALL_OUTPUT_CHARS)}`
		: trimmed;
}

export async function linkWorkspaceSdkIfEnabled(
	workspace: SandboxWorkspace,
	root: string,
	logger: Logger,
): Promise<void> {
	if (!isLinkWorkspaceSdkEnabled()) return;

	linkedPackagesPromise ??= packSandboxLinkedWorkspacePackages(logger).catch((error: unknown) => {
		linkedPackagesPromise = null;
		throw error;
	});
	const packedPackages = await linkedPackagesPromise;
	if (!packedPackages?.length) {
		linkedPackagesPromise = null;
		throw new Error(
			'N8N_INSTANCE_AI_SANDBOX_LINK_SDK is enabled, but workspace packages could not be packed. Run `pnpm build` in packages/@n8n/utils, packages/@n8n/errors, packages/workflow, and packages/@n8n/workflow-sdk, or unset N8N_INSTANCE_AI_SANDBOX_LINK_SDK.',
		);
	}

	const remotePaths: string[] = [];
	for (const packed of packedPackages) {
		const remotePath = joinWorkspacePath(root, packed.filename);
		remotePaths.push(remotePath);
		if (workspace.filesystem) {
			await writeWorkspaceFile(workspace, workspace.filesystem, remotePath, packed.tarball);
		} else {
			await writeFileViaSandbox(workspace, remotePath, packed.tarball);
		}
	}

	const tarballArgs = remotePaths
		.map((remotePath) => `'${escapeSingleQuotes(remotePath)}'`)
		.join(' ');
	const command = `npm install ${tarballArgs} --no-save --force ${resolveNpmInstallFlags(workspace)}`;
	const install = await runInSandbox(workspace, command, root);
	if (install.exitCode !== 0) {
		// Daytona returns all command output in stdout, so stderr alone is empty there.
		// npm prints its error summary to stderr, so put stderr last and keep the end of the output.
		const output = tailOutput([install.stdout, install.stderr].filter(Boolean).join('\n'));
		logger.error('Failed to link workspace packages into sandbox', {
			exitCode: install.exitCode,
			command,
			output,
		});
		throw new Error(
			`Failed to install workspace package tarballs (exit code ${install.exitCode}): ${output}`,
		);
	}

	logger.info('Linked workspace packages into sandbox', {
		packages: packedPackages.map((packed) => ({
			name: packed.packageName,
			version: packed.version,
			path: packed.packagePath,
		})),
	});
}

const NODE_CATALOG_PATH = 'node-types/index.txt';

/** Default version of each node type. `build.mjs` reads this file from the sandbox. */
const NODE_VERSIONS_PATH = 'node-types/versions.json';

/**
 * Runner script that executes a workflow TS file via tsx, calls validate() + toJSON(),
 * runs the SDK source lint, and outputs structured JSON to stdout.
 * Executed via: node --import tsx build.mjs ./src/workflow.ts
 *
 * A workflow file can omit node versions. Thus the script registers the default
 * node versions before it imports the file. The step is optional: an SDK without
 * the API, or a sandbox without the versions file, still builds a file that has
 * explicit versions.
 */
export const BUILD_MJS = `import { readFileSync } from 'node:fs';
const filePath = process.argv[2] || './src/workflow.ts';
async function registerDefaultNodeVersions() {
  try {
    const sdk = await import('@n8n/workflow-sdk');
    // The named exports of a CommonJS build can be on the default export only.
    const registerNodeVersions = sdk.registerNodeVersions ?? sdk.default?.registerNodeVersions;
    if (typeof registerNodeVersions !== 'function') return;
    const versionsUrl = new URL('./${NODE_VERSIONS_PATH}', import.meta.url);
    registerNodeVersions(JSON.parse(readFileSync(versionsUrl, 'utf8')));
  } catch {
    // Without the versions, the SDK reports each node that has no version.
  }
}
try {
  await registerDefaultNodeVersions();
  const mod = await import(filePath);
  const wf = mod.default;
  if (!wf || typeof wf.toJSON !== 'function') {
    console.log(JSON.stringify({ success: false, errors: ['Default export is not a workflow. Make sure your file has: export default workflow(...)'] }));
    process.exit(1);
  }
  const validation = wf.validate();
  const json = wf.toJSON({ tidyUp: true });
  const declaredOutputJson = typeof wf.generatePinData === 'function'
    ? wf.generatePinData().toJSON({ tidyUp: true })
    : undefined;
  const declaredOutputFixtures = declaredOutputJson?.pinData;
  // newCredential('name') without an id serializes to undefined. Report the names
  // apart, so the host can tell when the source asks for a different account.
  const newCredentialNames = Object.create(null);
  try {
    for (const node of json.nodes ?? []) {
      const configured = wf.getNode?.(node.name)?.config?.credentials;
      if (!configured || typeof configured !== 'object') continue;
      for (const [type, value] of Object.entries(configured)) {
        if (!value || typeof value !== 'object' || value.__newCredential !== true) continue;
        if (value.id !== undefined || typeof value.name !== 'string') continue;
        if (!Object.hasOwn(newCredentialNames, node.name)) newCredentialNames[node.name] = Object.create(null);
        newCredentialNames[node.name][type] = value.name;
      }
    }
  } catch {
    // The names only refine credential reuse, so a failure must not fail the build.
  }
  // The host runs the Python rules again with the real runner import policy.
  let lintWarnings = [];
  try {
    const { validateWorkflowBuilder } = await import('@n8n/workflow-sdk');
    const source = readFileSync(filePath, 'utf8');
    lintWarnings = validateWorkflowBuilder(wf, { lint: true, source }).lint
      .filter((issue) => issue.lintTarget !== 'pythonCode')
      .map((issue) => ({
        code: issue.code,
        message: issue.line ? \`line \${issue.line}: \${issue.message}\` : issue.message,
        nodeName: issue.nodeName,
        parameterPath: issue.parameterPath,
        severity: issue.severity,
      }));
  } catch {
    // Lint findings never block a save, so a lint failure must not fail the build.
  }
  const warnings = [...(validation.errors || []), ...(validation.warnings || []), ...lintWarnings];
  // Use a replacer to preserve undefined values as null — newCredential() produces
  // NewCredentialImpl which serializes to undefined in toJSON(). Without this,
  // JSON.stringify drops the credential keys entirely and the server can't resolve them.
  const replacer = (k, v) => v === undefined ? null : v;
  console.log(JSON.stringify({ success: true, workflow: json, declaredOutputFixtures, newCredentialNames, warnings }, replacer));
} catch (e) {
  console.log(JSON.stringify({ success: false, errors: [e instanceof Error ? e.message : String(e)] }));
  process.exit(1);
}
`;

/**
 * Build a searchable catalog line for a node type.
 * Format: nodeType | displayName | description | version | aliases: ...
 */
export function formatNodeCatalogLine(node: SearchableNodeDescription): string {
	const version = Array.isArray(node.version)
		? `v${node.version[node.version.length - 1]}`
		: `v${node.version}`;

	const parts = [node.name, node.displayName, node.description, version];

	if (node.codex?.alias && node.codex.alias.length > 0) {
		parts.push(`aliases: ${node.codex.alias.join(', ')}`);
	}

	return parts.join(' | ');
}

/**
 * Build the content of the node versions file: `{ "<node type>": <default version> }`.
 * The default version is the version that a new node gets. It is not always the latest one.
 * A versioned node has more than one description, so all of them are read together.
 */
export function formatNodeVersions(nodes: SearchableNodeDescription[]): string {
	const byName = new Map<string, SearchableNodeDescription[]>();
	for (const node of nodes) {
		const group = byName.get(node.name);
		if (group) group.push(node);
		else byName.set(node.name, [node]);
	}
	const versions: Record<string, number> = {};
	for (const [name, group] of byName) {
		const description = selectDefaultNodeDescription(group);
		const version = description ? getDefaultNodeVersion(description) : undefined;
		// A description without versions gives a value that is not finite.
		if (version !== undefined && Number.isFinite(version)) versions[name] = version;
	}
	// One entry on each line. A text search in `node-types/` then returns short lines.
	return JSON.stringify(versions, null, 1);
}

/**
 * Files that depend on the nodes of this instance. They are not in the content hash,
 * so each setup path must write them.
 */
function buildNodeTypeFiles(nodeTypes: SearchableNodeDescription[]): Map<string, string> {
	return new Map([
		[NODE_CATALOG_PATH, nodeTypes.map(formatNodeCatalogLine).join('\n')],
		[NODE_VERSIONS_PATH, formatNodeVersions(nodeTypes)],
	]);
}

async function writeNodeTypeFiles(
	workspace: SandboxWorkspace,
	root: string,
	nodeTypeFiles: Map<string, string>,
): Promise<void> {
	if (workspace.filesystem) {
		await writeWorkspaceFileBatch(workspace, workspace.filesystem, root, nodeTypeFiles);
		return;
	}
	for (const [path, content] of nodeTypeFiles) {
		await writeFileViaSandbox(workspace, joinWorkspacePath(root, path), content);
	}
}

/** Dirs the agent's `list_files` may probe; some providers 404 on missing dirs. */
const ALWAYS_PRESENT_DIRS: readonly string[] = ['src', 'chunks'];

async function writeWorkspaceFiles(
	workspace: SandboxWorkspace,
	root: string,
	files: Map<string, string>,
): Promise<void> {
	return await traceSandboxOperation(
		'write-files',
		{
			kind: 'batch',
			inputs: {
				fileCount: files.size,
				bytes: [...files.values()].reduce((sum, content) => sum + sandboxFileBytes(content), 0),
			},
		},
		async () => {
			const filesystem = workspace.filesystem;
			if (filesystem) {
				// Writes only create parent dirs as a side-effect of writing a file, so empty
				// dirs need their own call. Nothing orders the two, so they run together.
				await Promise.all([
					...ALWAYS_PRESENT_DIRS.map(
						async (dir) =>
							await createWorkspaceDirectory(workspace, filesystem, joinWorkspacePath(root, dir)),
					),
					writeWorkspaceFileBatch(workspace, filesystem, root, files),
				]);
				return;
			}

			const dirList = ALWAYS_PRESENT_DIRS.map(
				(dir) => `'${escapeSingleQuotes(joinWorkspacePath(root, dir))}'`,
			).join(' ');
			const result = await runInSandbox(workspace, `mkdir -p ${dirList}`);
			if (result.exitCode !== 0) {
				throw new Error(`Sandbox setup failed: ${result.stderr}`);
			}

			for (const [path, content] of files) {
				await writeFileViaSandbox(workspace, joinWorkspacePath(root, path), content);
			}
		},
	);
}

type WorkspaceFilesystem = NonNullable<SandboxWorkspace['filesystem']>;

async function writeWorkspaceFileBatch(
	workspace: SandboxWorkspace,
	filesystem: WorkspaceFilesystem,
	root: string,
	files: Map<string, string>,
): Promise<void> {
	const absoluteFiles = [...files].map(([path, content]) => ({
		path: joinWorkspacePath(root, path),
		content,
	}));
	const writeEach = async () =>
		await Promise.all(
			absoluteFiles.map(
				async ({ path, content }) => await writeWorkspaceFile(workspace, filesystem, path, content),
			),
		);
	if (!filesystem.writeFiles) {
		await writeEach();
		return;
	}
	try {
		await filesystem.writeFiles(absoluteFiles);
	} catch (error) {
		// Single writes keep their own command fallback.
		await traceSandboxOperation(
			'batch-write-fallback',
			{ inputs: { fileCount: absoluteFiles.length, error: getErrorMessage(error) } },
			writeEach,
		);
	}
}

async function createWorkspaceDirectory(
	workspace: SandboxWorkspace,
	filesystem: WorkspaceFilesystem,
	path: string,
): Promise<void> {
	try {
		await filesystem.mkdir(path, { recursive: true });
	} catch (error) {
		try {
			const result = await runInSandbox(workspace, `mkdir -p '${escapeSingleQuotes(path)}'`);
			if (result.exitCode === 0) return;

			throw new Error(result.stderr || `mkdir exited with code ${result.exitCode}`);
		} catch (fallbackError) {
			throw new Error(
				`Failed to create sandbox workspace directory "${path}": ${getErrorMessage(error)}; command fallback failed: ${getErrorMessage(fallbackError)}`,
			);
		}
	}
}

async function writeWorkspaceFile(
	workspace: SandboxWorkspace,
	filesystem: WorkspaceFilesystem,
	path: string,
	content: string | Buffer,
): Promise<void> {
	try {
		await filesystem.writeFile(path, content, { recursive: true });
	} catch (error) {
		try {
			await traceSandboxOperation(
				'file-command-fallback',
				{ inputs: { path } },
				async () => await writeFileViaSandbox(workspace, path, content),
			);
		} catch (fallbackError) {
			throw new Error(
				`Failed to write sandbox workspace file "${path}": ${getErrorMessage(error)}; command fallback failed: ${getErrorMessage(fallbackError)}`,
			);
		}
	}
}

async function readWorkspaceFile(
	workspace: SandboxWorkspace,
	path: string,
): Promise<string | null> {
	const filesystem = workspace.filesystem;
	if (filesystem?.readFile) {
		try {
			const content = await filesystem.readFile(path, { encoding: 'utf-8' });
			return typeof content === 'string' ? content : content.toString('utf-8');
		} catch {
			if (!workspace.sandbox) return null;
		}
	}

	return await readFileViaSandbox(workspace, path);
}

async function materializeKnowledgeBaseStep(
	workspace: SandboxWorkspace,
	root: string,
	context: InstanceAiContext,
	verifiedBundles: VerifiedWorkspaceBundles | undefined,
): Promise<void> {
	await setupStep('materialize-knowledge-base', async () => {
		await materializeKnowledgeBaseIntoWorkspace({
			workspace,
			verifiedBundles,
			root,
			logger: context.logger,
		});
	});
}

const INITIALIZATION_MARKER = '.sandbox-initialized';
const ASSISTANT_VOLUME_MOUNT_PATH = '/mnt/assistant';
export const ASSISTANT_BUNDLE_MANIFEST_FILENAME = '.assistant-bundle-manifest.json';
const ASSISTANT_VOLUME_MANIFEST_PATH = `${ASSISTANT_VOLUME_MOUNT_PATH}/${ASSISTANT_BUNDLE_MANIFEST_FILENAME}`;
export const ASSISTANT_VOLUME_MANIFEST_SCHEMA_VERSION = 1;

/** Fresh sandboxes this process already set up. Their marker may now exist. */
const initializedFreshSandboxes = new WeakSet<object>();
const WRITE_MARKER_COMMAND = `date -u +%Y-%m-%dT%H:%M:%SZ > ${INITIALIZATION_MARKER}`;

async function checkBakedWorkspace(
	workspace: SandboxWorkspace,
	root: string,
	expectedWorkspaceFilesHash: string,
	logger: Logger,
): Promise<'match' | 'mismatch' | 'absent'> {
	const manifestPath = joinWorkspacePath(root, ASSISTANT_BUNDLE_MANIFEST_FILENAME);
	let rawManifest: string | null;
	try {
		rawManifest = await readWorkspaceFile(workspace, manifestPath);
	} catch {
		return 'absent';
	}
	if (rawManifest === null) return 'absent';

	const manifest = parseVersionedWorkspaceManifest(rawManifest, {
		schemaVersion: ASSISTANT_VOLUME_MANIFEST_SCHEMA_VERSION,
		hashField: 'workspaceFilesHash',
	});
	if (manifest?.hash === expectedWorkspaceFilesHash) return 'match';

	logger.warn('Prebaked Daytona workspace manifest does not match; reinstalling from host bundle', {
		manifestPath,
		hashField: 'workspaceFilesHash',
		expected: expectedWorkspaceFilesHash,
		actual: manifest?.hash ?? null,
	});
	return 'mismatch';
}

async function uploadWorkspaceSdkTarballs(
	workspace: SandboxWorkspace,
	root: string,
	bundle: WorkspaceSdkBundle,
): Promise<void> {
	for (const { filename, tarball } of bundle.packages) {
		const remotePath = joinWorkspacePath(root, `${WORKSPACE_SDK_BUNDLE_DIR}/${filename}`);
		if (workspace.filesystem) {
			await writeWorkspaceFile(workspace, workspace.filesystem, remotePath, tarball);
		} else {
			await writeFileViaSandbox(workspace, remotePath, tarball);
		}
	}
}

async function hasMatchingAssistantVolume(
	workspace: SandboxWorkspace,
	expectedWorkspaceFilesHash: string,
	logger: Logger,
): Promise<boolean> {
	let rawManifest: string | null;
	try {
		rawManifest = await readWorkspaceFile(workspace, ASSISTANT_VOLUME_MANIFEST_PATH);
	} catch {
		return false;
	}
	if (rawManifest === null) return false;

	const manifest = parseVersionedWorkspaceManifest(rawManifest, {
		schemaVersion: ASSISTANT_VOLUME_MANIFEST_SCHEMA_VERSION,
		hashField: 'workspaceFilesHash',
	});
	if (manifest?.hash === expectedWorkspaceFilesHash) return true;

	logger.warn('Assistant shared volume manifest does not match; falling back to npm install', {
		mountPath: ASSISTANT_VOLUME_MOUNT_PATH,
		hashField: 'workspaceFilesHash',
		expected: expectedWorkspaceFilesHash,
		actual: manifest?.hash ?? null,
	});
	return false;
}

const KNOWLEDGE_BASE_TEMP_DIR = `.${SANDBOX_KNOWLEDGE_BASE_DIR}.tmp`;

function buildCopyAssistantVolumeCommand(configFileNames: Iterable<string>): string {
	const volumeConfigArgs = Array.from(
		configFileNames,
		(fileName) => `'${ASSISTANT_VOLUME_MOUNT_PATH}/${escapeSingleQuotes(fileName)}'`,
	).join(' ');
	const layoutDirs = [...ALWAYS_PRESENT_DIRS, 'node-types'].join(' ');
	return [
		`test -d '${ASSISTANT_VOLUME_MOUNT_PATH}/node_modules'`,
		`test -d '${ASSISTANT_VOLUME_MOUNT_PATH}/${SANDBOX_KNOWLEDGE_BASE_DIR}'`,
		`test -d '${ASSISTANT_VOLUME_MOUNT_PATH}/${WORKSPACE_SDK_BUNDLE_DIR}'`,
		`mkdir -p ${layoutDirs}`,
		// Drop source mode bits so copied files stay writable on future upgrades.
		`cp -f --no-preserve=mode ${volumeConfigArgs} .`,
		// Stage knowledge-base before moving it into place so a failed copy leaves no manifest.
		`rm -rf '${KNOWLEDGE_BASE_TEMP_DIR}'`,
		`cp -rT --no-preserve=mode '${ASSISTANT_VOLUME_MOUNT_PATH}/${SANDBOX_KNOWLEDGE_BASE_DIR}' '${KNOWLEDGE_BASE_TEMP_DIR}'`,
		`rm -rf '${SANDBOX_KNOWLEDGE_BASE_DIR}'`,
		`mv -T '${KNOWLEDGE_BASE_TEMP_DIR}' '${SANDBOX_KNOWLEDGE_BASE_DIR}'`,
		'rm -rf node_modules',
		`ln -s '${ASSISTANT_VOLUME_MOUNT_PATH}/node_modules' node_modules`,
		`rm -rf '${WORKSPACE_SDK_BUNDLE_DIR}'`,
		`ln -s '${ASSISTANT_VOLUME_MOUNT_PATH}/${WORKSPACE_SDK_BUNDLE_DIR}' '${WORKSPACE_SDK_BUNDLE_DIR}'`,
		WRITE_MARKER_COMMAND,
	].join(' && ');
}

/**
 * Undo what a failed volume copy can leave that the regular setup does not overwrite.
 * The marker goes first, so a partial cleanup cannot mark a broken workspace as set up.
 * Writes and `npm install` must not follow symlinks into the shared volume.
 */
async function cleanUpAssistantVolumeCopy(
	workspace: SandboxWorkspace,
	root: string,
	logger: Logger,
): Promise<void> {
	const command = [
		`rm -f ${INITIALIZATION_MARKER}`,
		...['node_modules', WORKSPACE_SDK_BUNDLE_DIR].map(
			(link) => `if [ -L '${link}' ]; then rm -f '${link}'; fi`,
		),
		`rm -rf '${KNOWLEDGE_BASE_TEMP_DIR}'`,
	].join(' && ');
	try {
		const result = await runInSandbox(workspace, command, { cwd: root });
		if (result.exitCode !== 0) {
			throw new Error(`exit code ${result.exitCode}: ${result.stderr}`);
		}
	} catch (error) {
		// The regular setup that follows reports any problem that is left.
		logger.debug('Failed to clean up the assistant shared volume copy', {
			error: getErrorMessage(error),
		});
	}
}

function assistantVolumeFallbackLogFields(error: unknown) {
	return {
		mountPath: ASSISTANT_VOLUME_MOUNT_PATH,
		step: error instanceof SandboxWorkspaceSetupError ? error.step : undefined,
		error: getErrorMessage(error).slice(0, 500),
	};
}

/**
 * Set the workspace up from the assistant shared volume. Returns false after a
 * failure, so the caller runs the regular setup instead.
 */
async function setUpWorkspaceFromAssistantVolume(
	workspace: SandboxWorkspace,
	root: string,
	context: InstanceAiContext,
	volumeSetup: {
		configFileNames: Iterable<string>;
		nodeTypeFiles: Map<string, string>;
		verifiedBundles: VerifiedWorkspaceBundles | undefined;
	},
): Promise<boolean> {
	try {
		await setupStep(
			'write-workspace-files',
			async () => await writeNodeTypeFiles(workspace, root, volumeSetup.nodeTypeFiles),
		);
	} catch (error) {
		context.logger.warn(
			'Failed to write the node catalog; skipping the assistant shared volume and falling back to npm install',
			assistantVolumeFallbackLogFields(error),
		);
		return false;
	}

	try {
		await setupStep('copy-assistant-volume', async () => {
			const copyResult = await runInSandbox(
				workspace,
				buildCopyAssistantVolumeCommand(volumeSetup.configFileNames),
				{ cwd: root },
			);
			if (copyResult.exitCode !== 0) {
				const detail = (copyResult.stderr || copyResult.stdout).trim();
				throw new Error(
					detail
						? `Failed to copy assistant shared volume: ${detail}`
						: `Failed to copy assistant shared volume (exit code ${copyResult.exitCode})`,
				);
			}
		});
		await materializeKnowledgeBaseStep(workspace, root, context, volumeSetup.verifiedBundles);
		return true;
	} catch (error) {
		context.logger.warn(
			'Failed to set up the workspace from the assistant shared volume; falling back to npm install',
			assistantVolumeFallbackLogFields(error),
		);
		await cleanUpAssistantVolumeCopy(workspace, root, context.logger);
		return false;
	}
}

async function installDependencies(
	workspace: SandboxWorkspace,
	root: string,
	logger: Logger,
	options: { writeMarker: boolean; cleanPreviousInstall?: boolean },
): Promise<void> {
	await setupStep('install-dependencies', async () => {
		// One deadline covers both attempts. The signal stops us waiting; it does not kill
		// the remote command, which the sandbox collects at its own timeout.
		const deadline = Date.now() + INSTALL_STEP_BUDGET_MS;
		const cleanPrefix = options.cleanPreviousInstall
			? 'rm -rf node_modules package-lock.json && '
			: '';
		const install = async (flags: string) =>
			await runInSandbox(
				workspace,
				`${cleanPrefix}npm install ${flags}${options.writeMarker ? ` && ${WRITE_MARKER_COMMAND}` : ''}`,
				{ cwd: root, abortSignal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) },
			);

		const flags = resolveNpmInstallFlags(workspace);
		let npmResult = await install(flags);
		if (
			npmResult.exitCode !== 0 &&
			flags !== NPM_INSTALL_FLAGS_REFRESH_METADATA &&
			Date.now() < deadline
		) {
			// A snapshot older than the pinned SDK version holds a packument that cannot
			// resolve it. That is the one failure the cache causes, and refreshing metadata
			// is the only way out, so retry once with whatever budget is left. Providers
			// that already refresh have nothing left to try.
			logger.warn('Sandbox npm install failed against the cache; refreshing metadata', {
				stderr: npmResult.stderr.slice(0, 500),
				remainingMs: deadline - Date.now(),
			});
			npmResult = await install(NPM_INSTALL_FLAGS_REFRESH_METADATA);
		}
		if (npmResult.exitCode !== 0) {
			throw new Error(`Sandbox npm install failed: ${npmResult.stderr}`);
		}
	});
}

async function resolveWorkspaceRoot(workspace: SandboxWorkspace): Promise<string> {
	return await setupStep('resolve-workspace-root', async () => await getWorkspaceRoot(workspace));
}

async function readInitializationMarker(
	workspace: SandboxWorkspace,
	root: string,
): Promise<string | null> {
	return await setupStep(
		'read-initialization-marker',
		async () => await readWorkspaceFile(workspace, joinWorkspacePath(root, INITIALIZATION_MARKER)),
	);
}

/**
 * Whether workspace setup finished in this sandbox. The marker lives in the
 * sandbox, so a sandbox that the provider recreated reports `false`.
 */
export async function isSandboxWorkspaceInitialized(workspace: SandboxWorkspace): Promise<boolean> {
	const root = await resolveWorkspaceRoot(workspace);
	return (await readInitializationMarker(workspace, root)) !== null;
}

/**
 * Initialize the sandbox workspace for the workflow builder agent.
 * Idempotent — skips if already initialized (checks marker file).
 *
 * Writes config files, workflow JSONs, and the node catalog into the workspace.
 *
 * @returns true if initialization ran, false if already initialized
 */
export async function setupSandboxWorkspace(
	workspace: SandboxWorkspace,
	context: InstanceAiContext,
	options: { verifiedBundles?: VerifiedWorkspaceBundles } = {},
): Promise<boolean> {
	return await traceSandboxOperation(
		'initialize-workspace',
		{ processResult: (initialized) => ({ outputs: { initialized, reused: !initialized } }) },
		async () => {
			// Check marker file for idempotency. A sandbox this process just created cannot have one.
			const root = await resolveWorkspaceRoot(workspace);
			const sandbox = workspace.sandbox;
			const marker =
				sandbox?.createdFreshSandbox && !initializedFreshSandboxes.has(sandbox)
					? null
					: await readInitializationMarker(workspace, root);
			if (marker !== null) {
				await materializeKnowledgeBaseStep(workspace, root, context, options.verifiedBundles);
				return false;
			}

			// ── Collect all files ──────────────────────────────────────────────────

			const linkSdk = isLinkWorkspaceSdkEnabled();
			const sdkBundle = linkSdk ? null : await loadWorkspaceSdkBundle(context.logger);
			const files = new Map<string, string>();

			files.set(
				'package.json',
				sdkBundle ? buildSnapshotPackageJson(sdkBundle.packages) : PACKAGE_JSON,
			);
			files.set('tsconfig.json', TSCONFIG_JSON);
			files.set('build.mjs', BUILD_MJS);
			files.set(WORKFLOW_DIAGNOSTICS_FILENAME, await loadWorkflowDiagnosticsWorker());
			const configFileNames = [...files.keys()];
			if (sdkBundle) {
				files.set(WORKSPACE_SDK_BUNDLE_MANIFEST_PATH, sdkBundle.manifestJson);
			}
			const workspaceFilesHash = computeWorkspaceContentHash(files);

			// Node types catalog
			const nodeTypes = await setupStep(
				'list-node-types',
				async () => await context.nodeService.listSearchable(),
			);
			const nodeTypeFiles = buildNodeTypeFiles(nodeTypes);
			for (const [path, content] of nodeTypeFiles) files.set(path, content);

			if (
				!linkSdk &&
				sandbox?.provider === 'n8n-sandbox' &&
				(await hasMatchingAssistantVolume(workspace, workspaceFilesHash, context.logger)) &&
				(await setUpWorkspaceFromAssistantVolume(workspace, root, context, {
					configFileNames,
					nodeTypeFiles,
					verifiedBundles: options.verifiedBundles,
				}))
			) {
				context.logger.info('Copied assistant shared volume; skipped npm install', {
					mountPath: ASSISTANT_VOLUME_MOUNT_PATH,
					workspaceFilesHash,
				});
				initializedFreshSandboxes.add(sandbox);
				return true;
			}

			const bakedWorkspaceState =
				!linkSdk && sandbox?.provider === 'daytona'
					? await checkBakedWorkspace(workspace, root, workspaceFilesHash, context.logger)
					: 'absent';

			if (bakedWorkspaceState === 'match' && sandbox) {
				await setupStep(
					'write-workspace-files',
					async () => await writeNodeTypeFiles(workspace, root, nodeTypeFiles),
				);
				await materializeKnowledgeBaseStep(workspace, root, context, options.verifiedBundles);
				await setupStep('write-initialization-marker', async () => {
					const result = await runInSandbox(workspace, WRITE_MARKER_COMMAND, { cwd: root });
					if (result.exitCode !== 0) {
						throw new Error(`Failed to write the initialization marker: ${result.stderr}`);
					}
				});
				context.logger.info('Reused prebaked Daytona workspace; skipped npm install', {
					workspaceFilesHash,
				});
				initializedFreshSandboxes.add(sandbox);
				return true;
			}

			// ── Write workspace files ──────────────────────────────────────────────

			await setupStep('write-workspace-files', async () => {
				await writeWorkspaceFiles(workspace, root, files);
				if (sdkBundle) {
					await uploadWorkspaceSdkTarballs(workspace, root, sdkBundle);
				}
			});
			await materializeKnowledgeBaseStep(workspace, root, context, options.verifiedBundles);

			// npm install (must run after package.json is in place). The marker must come
			// after the SDK link when that runs; otherwise it rides on the install command.
			await installDependencies(workspace, root, context.logger, {
				writeMarker: !linkSdk,
				cleanPreviousInstall: bakedWorkspaceState === 'mismatch',
			});

			if (linkSdk) {
				await setupStep(
					'link-workspace-sdk',
					async () => await linkWorkspaceSdkIfEnabled(workspace, root, context.logger),
				);
				await setupStep('write-initialization-marker', async () => {
					const result = await runInSandbox(workspace, WRITE_MARKER_COMMAND, { cwd: root });
					if (result.exitCode !== 0) {
						throw new Error(`Failed to write the initialization marker: ${result.stderr}`);
					}
				});
			}

			if (sandbox) initializedFreshSandboxes.add(sandbox);
			return true;
		},
	);
}
