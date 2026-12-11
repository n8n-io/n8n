const { packWorkspaceSdkMockState, resolveMockWorkspaceRoot, sandboxFsMockState } = vi.hoisted(
	() => ({
		packWorkspaceSdkMockState: {
			isEnabled: false,
			packSandboxLinkedWorkspacePackages: vi.fn(),
			packSnapshotWorkspacePackages: vi.fn().mockResolvedValue([
				{
					filename: 'n8n-workflow-sdk-1.6.0.tgz',
					packageName: '@n8n/workflow-sdk',
					packagePath: '/repo/packages/@n8n/workflow-sdk',
					tarball: Buffer.from('sdk-tarball'),
					version: '1.6.0',
				},
			]),
		},
		resolveMockWorkspaceRoot: async (workspace: {
			filesystem?: { basePath?: string };
		}): Promise<string> => {
			await Promise.resolve();
			const basePath = workspace.filesystem?.basePath;
			if (typeof basePath === 'string' && basePath.length > 0) {
				return basePath;
			}

			return '/home/daytona/workspace';
		},
		// Mutable mock state for `../sandbox-fs`. A top-level `vi.mock` (below)
		// delegates to these, so each test swaps behaviour by assigning here —
		// no per-test `vi.resetModules()` + dynamic `import`, which races and
		// flakes when many vitest processes run concurrently (e.g. CI).
		sandboxFsMockState: {
			runInSandbox:
				vi.fn<
					(
						...args: [SandboxWorkspace, string, string?]
					) => Promise<{ exitCode: number; stdout: string; stderr: string }>
				>(),
			readFileViaSandbox: vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>(),
		},
	}),
);

vi.mock('../pack-workspace-sdk', () => ({
	isLinkWorkspaceSdkEnabled: () => packWorkspaceSdkMockState.isEnabled,
	packSandboxLinkedWorkspacePackages: packWorkspaceSdkMockState.packSandboxLinkedWorkspacePackages,
	packSnapshotWorkspacePackages: packWorkspaceSdkMockState.packSnapshotWorkspacePackages,
}));

vi.mock('@n8n/agents/sandbox', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		getWorkspaceRoot: resolveMockWorkspaceRoot,
	};
});

vi.mock('../sandbox-fs', () => ({
	runInSandbox: async (...args: [SandboxWorkspace, string, string?]) =>
		await sandboxFsMockState.runInSandbox(...args),
	readFileViaSandbox: async (...args: [SandboxWorkspace, string]) =>
		await sandboxFsMockState.readFileViaSandbox(...args),
	writeFileViaSandbox: async (workspace: SandboxWorkspace, path: string) => {
		const result = await sandboxFsMockState.runInSandbox(workspace, `write '${path}'`);
		if (result.exitCode !== 0) {
			throw new Error(`Failed to write file ${path}: ${result.stderr}`);
		}
	},
	retryTransientSandboxIo: async (op: () => Promise<unknown>) => await op(),
	isTransientSandboxIoError: () => false,
	escapeSingleQuotes: (value: string) => value.replace(/'/g, "'\\''"),
}));

import { PORTABLE_WORKSPACE_ROOT } from '@n8n/agents/sandbox';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { jsonParse } from 'n8n-workflow';
import type { Mock } from 'vitest';

import { buildKnowledgeBaseWorkspaceBundle } from '../../knowledge-base/materialize-knowledge-base';
import type { InstanceAiContext, SearchableNodeDescription } from '../../types';
import { computeWorkspaceContentHash } from '../compute-workspace-content-hash';
import type { SandboxWorkspace } from '../sandbox-fs';
import {
	BUILD_MJS,
	buildSnapshotPackageJson,
	isSandboxWorkspaceInitialized,
	setupSandboxWorkspace,
	TSCONFIG_JSON,
	type formatNodeCatalogLine as formatNodeCatalogLineFunction,
	type formatNodeVersions as formatNodeVersionsFunction,
} from '../sandbox-setup';
import {
	loadWorkflowDiagnosticsWorker,
	WORKFLOW_DIAGNOSTICS_FILENAME,
} from '../sandbox-typescript';
import {
	buildWorkspaceSdkBundle,
	WORKSPACE_SDK_BUNDLE_MANIFEST_PATH,
} from '../workspace-sdk-bundle';

type SetupSandboxWorkspace = typeof setupSandboxWorkspace;
type FormatNodeCatalogLine = typeof formatNodeCatalogLineFunction;
type FormatNodeVersions = typeof formatNodeVersionsFunction;
type LinkWorkspaceSdkIfEnabled = (
	workspace: SandboxWorkspace,
	root: string,
	logger: { error: Mock; info: Mock; warn: Mock; debug: Mock },
) => Promise<void>;
type RunInSandboxMock = Mock<
	(
		...args: [SandboxWorkspace, string, string?]
	) => Promise<{ exitCode: number; stdout: string; stderr: string }>
>;
type ReadFileViaSandboxMock = Mock<(...args: [SandboxWorkspace, string]) => Promise<string | null>>;
const LINK_WORKSPACE_SDK_ENV = 'N8N_INSTANCE_AI_SANDBOX_LINK_SDK';

function restoreLinkWorkspaceSdkEnv(value: string | undefined): void {
	if (value === undefined) {
		delete process.env[LINK_WORKSPACE_SDK_ENV];
	} else {
		process.env[LINK_WORKSPACE_SDK_ENV] = value;
	}
}

function createSetupContext(): InstanceAiContext {
	return {
		logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
		nodeService: {
			listSearchable: vi.fn().mockResolvedValue([]),
		},
		workflowService: {
			list: vi.fn().mockResolvedValue({ workflows: [], total: 0, totalInScope: 0 }),
			get: vi.fn(),
		},
	} as unknown as InstanceAiContext;
}

function mockDaytonaExecuteCommand(command: string): {
	exitCode: number;
	stdout: string;
	stderr: string;
} {
	if (command === 'echo $HOME') {
		return { exitCode: 0, stdout: '/home/daytona\n', stderr: '' };
	}

	if (command.startsWith('cat ')) {
		return { exitCode: 1, stdout: '', stderr: '' };
	}

	return { exitCode: 0, stdout: '', stderr: '' };
}

function createFilesystemWorkspace(
	writeFile: Mock<(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>>,
	mkdir?: Mock<(...args: [string, { recursive?: boolean }?]) => Promise<void>>,
	sandboxProvider: 'daytona' | 'n8n-sandbox' = 'daytona',
): SandboxWorkspace {
	return {
		filesystem: {
			provider: 'daytona',
			writeFile,
			mkdir:
				mkdir ??
				vi.fn<(...args: [string, { recursive?: boolean }?]) => Promise<void>>(async () => {}),
		},
		sandbox: {
			provider: sandboxProvider,
			executeCommand: vi.fn(async (command: string) => {
				await Promise.resolve();
				return mockDaytonaExecuteCommand(command);
			}),
		},
	};
}

function createLocalWorkspace(
	writeFile: Mock<(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>>,
	mkdir?: Mock<(...args: [string, { recursive?: boolean }?]) => Promise<void>>,
	readFile: Mock<(...args: [string]) => Promise<string | Buffer>> = vi.fn(
		async () => await Promise.reject(new Error('ENOENT')),
	),
): SandboxWorkspace {
	return {
		filesystem: {
			provider: 'local',
			basePath: '/sandbox',
			readFile,
			writeFile,
			mkdir:
				mkdir ??
				vi.fn<(...args: [string, { recursive?: boolean }?]) => Promise<void>>(
					async () => await Promise.resolve(),
				),
		},
		sandbox: {
			executeCommand: vi.fn().mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' }),
		},
	};
}

function loadSetupSandboxWorkspaceWithFsMocks(
	runInSandbox: RunInSandboxMock,
	readFileViaSandbox: ReadFileViaSandboxMock,
): SetupSandboxWorkspace {
	packWorkspaceSdkMockState.isEnabled = false;
	sandboxFsMockState.runInSandbox = runInSandbox;
	sandboxFsMockState.readFileViaSandbox = readFileViaSandbox;
	return setupSandboxWorkspace;
}

async function loadLinkWorkspaceSdkWithMocks(
	packSandboxLinkedWorkspacePackages: Mock,
	runInSandbox: RunInSandboxMock,
): Promise<LinkWorkspaceSdkIfEnabled> {
	packWorkspaceSdkMockState.isEnabled = true;
	packWorkspaceSdkMockState.packSandboxLinkedWorkspacePackages.mockReset();
	packWorkspaceSdkMockState.packSandboxLinkedWorkspacePackages.mockImplementation(
		packSandboxLinkedWorkspacePackages,
	);
	vi.resetModules();
	vi.doMock('../sandbox-fs', () => ({
		runInSandbox,
		readFileViaSandbox: vi.fn(),
		writeFileViaSandbox: vi.fn(),
		retryTransientSandboxIo: async (op: () => Promise<unknown>) => await op(),
		isTransientSandboxIoError: () => false,
		escapeSingleQuotes: (value: string) => value.replace(/'/g, "'\\''"),
	}));

	const sandboxSetup = (await import('../sandbox-setup.js')) as {
		linkWorkspaceSdkIfEnabled: LinkWorkspaceSdkIfEnabled;
	};

	return sandboxSetup.linkWorkspaceSdkIfEnabled;
}

async function loadSandboxPackageJson(linkSdk: boolean): Promise<{
	dependencies: Record<string, string>;
	devDependencies: Record<string, string>;
}> {
	// Ensure no leftover sandbox-fs mock from a sibling describe affects this fresh
	// import, then re-import sandbox-setup so its env-dependent PACKAGE_JSON constant
	// is re-evaluated. Using `await import` (rather than `vi.importActual`) keeps the
	// module-cache interaction consistent with the doMock-based loaders above.
	packWorkspaceSdkMockState.isEnabled = linkSdk;
	vi.doUnmock('../sandbox-fs');
	vi.resetModules();
	if (linkSdk) {
		process.env.N8N_INSTANCE_AI_SANDBOX_LINK_SDK = '1';
	} else {
		delete process.env.N8N_INSTANCE_AI_SANDBOX_LINK_SDK;
	}

	const sandboxSetup = await import('../sandbox-setup.js');
	const packageJson = sandboxSetup.PACKAGE_JSON;

	return jsonParse<{
		dependencies: Record<string, string>;
		devDependencies: Record<string, string>;
	}>(packageJson);
}

describe('PACKAGE_JSON', () => {
	const originalLinkSdk = process.env.N8N_INSTANCE_AI_SANDBOX_LINK_SDK;

	afterEach(() => {
		vi.resetModules();
		packWorkspaceSdkMockState.isEnabled = false;
		restoreLinkWorkspaceSdkEnv(originalLinkSdk);
	});

	it('should include a registry SDK dependency when workspace SDK linking is disabled', async () => {
		const packageJson = await loadSandboxPackageJson(false);

		expect(packageJson.dependencies['@n8n/workflow-sdk']).toBeDefined();
		expect(packageJson.dependencies.tsx).toBeDefined();
		expect(packageJson.dependencies.typescript).toBe('7.0.2');
	});

	it('should omit the registry SDK dependency when workspace SDK linking is enabled', async () => {
		const packageJson = await loadSandboxPackageJson(true);

		expect(packageJson.dependencies).not.toHaveProperty('@n8n/workflow-sdk');
		expect(packageJson.dependencies.tsx).toBeDefined();
		expect(packageJson.dependencies.typescript).toBe('7.0.2');
	});

	it('should use local tarballs for snapshot workspace packages', async () => {
		const { buildSnapshotPackageJson } = await import('../sandbox-setup.js');

		const packageJson = jsonParse<{
			dependencies: Record<string, string>;
			overrides: Record<string, string>;
		}>(
			buildSnapshotPackageJson([
				{
					filename: 'n8n-utils-1.55.0.tgz',
					packageName: '@n8n/utils',
				},
				{
					filename: 'n8n-workflow-sdk-0.41.0.tgz',
					packageName: '@n8n/workflow-sdk',
				},
			]),
		);

		expect(packageJson.dependencies).toMatchObject({
			'@n8n/utils': 'file:.n8n-packages/n8n-utils-1.55.0.tgz',
			'@n8n/workflow-sdk': 'file:.n8n-packages/n8n-workflow-sdk-0.41.0.tgz',
			tsx: expect.any(String),
			typescript: '7.0.2',
		});
		expect(packageJson.overrides).toEqual({
			'@n8n/utils': 'file:.n8n-packages/n8n-utils-1.55.0.tgz',
			'@n8n/workflow-sdk': 'file:.n8n-packages/n8n-workflow-sdk-0.41.0.tgz',
		});
	});
});
describe('BUILD_MJS', () => {
	let dir: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'instance-ai-build-mjs-'));
		const sdkDir = join(dir, 'node_modules', '@n8n', 'workflow-sdk');
		await mkdir(sdkDir, { recursive: true });
		await writeFile(
			join(sdkDir, 'package.json'),
			JSON.stringify({ name: '@n8n/workflow-sdk', type: 'module', exports: './index.js' }),
		);
		await writeFile(join(dir, 'workflow.mjs'), WORKFLOW_STUB);
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const WORKFLOW_STUB = `export default {
  validate: () => ({ errors: [], warnings: [{ code: 'GRAPH', message: 'graph warning', severity: 'warning' }] }),
  toJSON: () => ({ name: 'wf', nodes: [], connections: {} }),
};
`;

	async function runBuild(sdkSource: string): Promise<{ success: boolean; warnings: unknown[] }> {
		await writeFile(join(dir, 'node_modules', '@n8n', 'workflow-sdk', 'index.js'), sdkSource);
		vi.resetModules();
		const { BUILD_MJS } = await import('../sandbox-setup.js');
		await writeFile(join(dir, 'build.mjs'), BUILD_MJS);
		const stdout = execFileSync(process.execPath, ['build.mjs', join(dir, 'workflow.mjs')], {
			cwd: dir,
			encoding: 'utf8',
		});
		return jsonParse<{ success: boolean; warnings: unknown[] }>(stdout);
	}

	it('should report SDK source lint findings with the build warnings', async () => {
		const result = await runBuild(`export function validateWorkflowBuilder(wf, options) {
  if (!options.lint || !options.source.includes('export default')) throw new Error('bad options');
  return { lint: [
    { code: 'JS_LINT', message: 'js finding', line: 3, nodeName: 'Code', parameterPath: 'jsCode', severity: 'informational', lintTarget: 'jsCode' },
    { code: 'PY_LINT', message: 'py finding', nodeName: 'Py', severity: 'informational', lintTarget: 'pythonCode' },
    { code: 'SDK_LINT', message: 'sdk finding', severity: 'informational' },
  ] };
}
`);

		expect(result.success).toBe(true);
		expect(result.warnings).toEqual([
			{ code: 'GRAPH', message: 'graph warning', severity: 'warning' },
			{
				code: 'JS_LINT',
				message: 'line 3: js finding',
				nodeName: 'Code',
				parameterPath: 'jsCode',
				severity: 'informational',
			},
			{
				code: 'SDK_LINT',
				message: 'sdk finding',
				nodeName: null,
				parameterPath: null,
				severity: 'informational',
			},
		]);
	});

	describe('node versions', () => {
		// The workflow file reports what it sees when it is imported.
		const REPORTING_WORKFLOW = `const seen = {
  registered: globalThis.registeredVersions ?? null,
  node: typeof node,
  workflow: typeof workflow,
};
export default {
  validate: () => ({ errors: [], warnings: [{ code: 'SEEN', message: JSON.stringify(seen) }] }),
  toJSON: () => ({ name: 'wf', nodes: [], connections: {} }),
};
`;
		const SDK_WITH_VERSIONS = `export const SDK_IMPORTABLE_FUNCTIONS = ['node'];
export function node() {}
export function workflow() {}
export function registerNodeVersions(versions) { globalThis.registeredVersions = versions; }
export function validateWorkflowBuilder() { return { lint: [] }; }
`;
		// The SDK functions are not globals: a workflow file must import them.
		const noGlobals = { node: 'undefined', workflow: 'undefined' };

		async function seenByWorkflowFile(sdkSource: string): Promise<unknown> {
			await writeFile(join(dir, 'workflow.mjs'), REPORTING_WORKFLOW);
			const result = await runBuild(sdkSource);
			expect(result.success).toBe(true);
			const [warning] = result.warnings as Array<{ message: string }>;
			return jsonParse(warning.message);
		}

		it('registers the node versions before it imports the workflow file', async () => {
			await mkdir(join(dir, 'node-types'));
			await writeFile(
				join(dir, 'node-types', 'versions.json'),
				JSON.stringify({ 'n8n-nodes-base.set': 3.4 }),
			);

			expect(await seenByWorkflowFile(SDK_WITH_VERSIONS)).toEqual({
				registered: { 'n8n-nodes-base.set': 3.4 },
				...noGlobals,
			});
		});

		it('still builds when the versions file is missing or is not JSON', async () => {
			const withoutVersions = { registered: null, ...noGlobals };
			expect(await seenByWorkflowFile(SDK_WITH_VERSIONS)).toEqual(withoutVersions);

			await mkdir(join(dir, 'node-types'));
			await writeFile(join(dir, 'node-types', 'versions.json'), '{ not json');
			expect(await seenByWorkflowFile(SDK_WITH_VERSIONS)).toEqual(withoutVersions);
		});

		it('still builds with an SDK that has no version registry', async () => {
			await mkdir(join(dir, 'node-types'));
			await writeFile(join(dir, 'node-types', 'versions.json'), JSON.stringify({ a: 1 }));

			expect(
				await seenByWorkflowFile(
					'export function validateWorkflowBuilder() { return { lint: [] }; }\n',
				),
			).toEqual({ registered: null, ...noGlobals });
		});
	});

	it('should still succeed when the SDK source lint throws', async () => {
		const result = await runBuild(
			"export function validateWorkflowBuilder() { throw new Error('lint crashed'); }\n",
		);

		expect(result.success).toBe(true);
		expect(result.warnings).toEqual([
			{ code: 'GRAPH', message: 'graph warning', severity: 'warning' },
		]);
	});
});

describe('BUILD_MJS with the workspace SDK', () => {
	const exec = promisify(execFile);
	const BUILD_TIMEOUT_MS = 60_000;
	let dir: string;

	type BuildOutput = {
		success: boolean;
		errors?: string[];
		workflow?: { nodes: Array<{ name: string; type: string; typeVersion: number }> };
	};

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'instance-ai-build-mjs-sdk-'));
		await mkdir(join(dir, 'node_modules', '@n8n'), { recursive: true });
		await mkdir(join(dir, 'src'));
		await symlink(
			dirname(require.resolve('@n8n/workflow-sdk/package.json')),
			join(dir, 'node_modules', '@n8n', 'workflow-sdk'),
		);
		await symlink(dirname(require.resolve('tsx/package.json')), join(dir, 'node_modules', 'tsx'));
		vi.doUnmock('../sandbox-fs');
		packWorkspaceSdkMockState.isEnabled = false;
		vi.resetModules();
		const { BUILD_MJS, PACKAGE_JSON } = await import('../sandbox-setup.js');
		await writeFile(join(dir, 'package.json'), PACKAGE_JSON);
		await writeFile(join(dir, 'build.mjs'), BUILD_MJS);
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	async function writeVersions(versions: Record<string, number>): Promise<void> {
		await mkdir(join(dir, 'node-types'), { recursive: true });
		await writeFile(join(dir, 'node-types', 'versions.json'), JSON.stringify(versions));
	}

	/** Runs the build as the sandbox does. A failed build exits with code 1 and still prints JSON. */
	async function build(source: string): Promise<BuildOutput> {
		const file = join(dir, 'src', 'workflow.ts');
		await writeFile(file, source);
		const stdout = await exec(process.execPath, ['--import', 'tsx', 'build.mjs', file], {
			cwd: dir,
			timeout: BUILD_TIMEOUT_MS,
		}).then(
			(result) => result.stdout,
			(error: { stdout?: string }) => error.stdout ?? '',
		);
		return jsonParse<BuildOutput>(stdout.trim().split('\n').pop() ?? '');
	}

	const nodeVersions = (output: BuildOutput) =>
		Object.fromEntries(
			(output.workflow?.nodes ?? []).map((node) => [node.name, [node.type, node.typeVersion]]),
		);

	it(
		'builds a compact workflow file that has no node versions',
		async () => {
			await writeVersions({
				'n8n-nodes-base.manualTrigger': 1,
				'n8n-nodes-base.httpRequest': 4.2,
				'n8n-nodes-base.if': 2.2,
				'@n8n/n8n-nodes-langchain.agent': 3,
				'@n8n/n8n-nodes-langchain.lmChatOpenAi': 1.2,
				'n8n-nodes-community.thing': 7,
			});

			const output = await build(`import { workflow, node, trigger, ifElse, languageModel, expr } from '@n8n/workflow-sdk';
const start = trigger('manualTrigger', 'Start');
const fetchData = node('httpRequest', 'Fetch Data', { url: 'https://example.com' });
const check = ifElse('Check', {
  conditions: [{ leftValue: expr('{{ $json.ok }}'), rightValue: true, operator: { type: 'boolean', operation: 'equals' } }],
});
const model = languageModel('langchain.lmChatOpenAi', 'Model');
const agent = node('langchain.agent', 'Agent', { text: 'Hello' }, { subnodes: { model } });
const custom = node('n8n-nodes-community.thing', 'Custom');
export default workflow('compact', 'Compact')
  .add(start)
  .to(fetchData)
  .to(check.onTrue(agent).onFalse(custom));
`);

			expect(output.errors).toBeUndefined();
			expect(output.success).toBe(true);
			expect(nodeVersions(output)).toEqual({
				Start: ['n8n-nodes-base.manualTrigger', 1],
				'Fetch Data': ['n8n-nodes-base.httpRequest', 4.2],
				Check: ['n8n-nodes-base.if', 2.2],
				Model: ['@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.2],
				Agent: ['@n8n/n8n-nodes-langchain.agent', 3],
				Custom: ['n8n-nodes-community.thing', 7],
			});
		},
		BUILD_TIMEOUT_MS,
	);

	it(
		'still builds a workflow file that has explicit versions when no versions file exists',
		async () => {
			// An older sandbox does not have the versions file.
			const output = await build(`import { workflow, node as sdkNode, trigger } from '@n8n/workflow-sdk';
const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
const done = sdkNode('noOp', 'Done', {}, { version: 1 });
export default workflow('wf-id', 'With imports').add(start).to(done);
`);

			expect(output.errors).toBeUndefined();
			expect(output.success).toBe(true);
			expect(nodeVersions(output)).toEqual({
				Start: ['n8n-nodes-base.manualTrigger', 1],
				Done: ['n8n-nodes-base.noOp', 1],
			});
		},
		BUILD_TIMEOUT_MS,
	);

	it(
		'reports the node type when no version is known for it',
		async () => {
			await writeVersions({ 'n8n-nodes-base.manualTrigger': 1 });

			const output = await build(`import { workflow, node, trigger } from '@n8n/workflow-sdk';
const start = trigger('manualTrigger', 'Start');
const unknown = node('n8n-nodes-community.unknown', 'Unknown');
export default workflow('unknown', 'Unknown').add(start).to(unknown);
`);

			expect(output.success).toBe(false);
			// The SDK owns the wording. It names the default version or the latest version.
			expect(output.errors?.join('\n')).toMatch(
				/cannot find the \w+ version of node type 'n8n-nodes-community\.unknown'/,
			);
		},
		BUILD_TIMEOUT_MS,
	);

	it(
		'reports a missing import, because the SDK functions are not globals',
		async () => {
			const output = await build(`import { workflow } from '@n8n/workflow-sdk';
const start = trigger('manualTrigger', 'Start', {}, { version: 1 });
export default workflow('no-import', 'No import').add(start);
`);

			expect(output.success).toBe(false);
			expect(output.errors?.join('\n')).toContain('trigger is not defined');
		},
		BUILD_TIMEOUT_MS,
	);
});

/** npm install commands issued, ignoring how cwd/options were passed. */
function installCommandsFrom(runInSandbox: RunInSandboxMock): string[] {
	return runInSandbox.mock.calls
		.map(([, command]) => command)
		.filter((command) => command.startsWith('npm install'))
		.map((command) => command.split(' && ')[0]);
}

describe('setupSandboxWorkspace', () => {
	afterEach(() => {
		vi.doUnmock('../sandbox-fs');
		vi.resetModules();
		packWorkspaceSdkMockState.isEnabled = false;
	});

	it('writes the initialized marker in the same command as a successful npm install', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue(null);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});

		await expect(setup(createFilesystemWorkspace(writeFile), createSetupContext())).resolves.toBe(
			true,
		);

		const installCommand = runInSandbox.mock.calls
			.map(([, command]) => command)
			.find((command) => command.startsWith('npm install'));
		expect(installCommand).toMatch(/^npm install [^&]+ && .*> '?\.sandbox-initialized'?$/);
		expect(writeFile.mock.calls.map(([path]) => path)).not.toContain(
			'/home/daytona/workspace/.sandbox-initialized',
		);
	});

	it('writes the initialized marker after linking the workspace SDK', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue(null);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		packWorkspaceSdkMockState.isEnabled = true;
		packWorkspaceSdkMockState.packSandboxLinkedWorkspacePackages.mockResolvedValue([
			{
				filename: 'workflow-sdk.tgz',
				tarball: Buffer.from('sdk'),
				version: '1.0.0',
				packageName: '@n8n/workflow-sdk',
				packagePath: '/host/sdk',
			},
		]);

		await expect(
			setup(createFilesystemWorkspace(vi.fn(async () => {})), createSetupContext()),
		).resolves.toBe(true);

		const commands = runInSandbox.mock.calls.map(([, command]) => command);
		const markerIndex = commands.findIndex((command) => command.includes('.sandbox-initialized'));
		const linkIndex = commands.findIndex((command) => command.includes('workflow-sdk.tgz'));
		expect(linkIndex).toBeGreaterThan(-1);
		expect(markerIndex).toBeGreaterThan(linkIndex);
	});

	it('writes workspace files one by one when the batch write fails', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue(null);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});
		const workspace = createFilesystemWorkspace(writeFile);
		if (!workspace.filesystem) throw new Error('Expected test workspace to include a filesystem');
		workspace.filesystem.writeFiles = vi.fn(async () => {
			throw new Error('bulk upload failed');
		});

		await expect(setup(workspace, createSetupContext())).resolves.toBe(true);

		expect(writeFile.mock.calls.map(([path]) => path)).toContain(
			'/home/daytona/workspace/package.json',
		);
	});

	it('reads the initialization marker when setup already ran in this fresh sandbox', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue(null);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const workspace = createFilesystemWorkspace(vi.fn(async () => {}));
		workspace.sandbox = { ...workspace.sandbox, createdFreshSandbox: true };

		await expect(setup(workspace, createSetupContext())).resolves.toBe(true);
		readFileViaSandbox.mockResolvedValue('2024-01-01T00:00:00Z');

		await expect(setup(workspace, createSetupContext())).resolves.toBe(false);
	});

	it('writes workspace files in one batch when the filesystem supports it', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue(null);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});
		const writeFiles = vi.fn<
			(...args: [Array<{ path: string; content: string | Buffer }>]) => Promise<void>
		>(async () => {});
		const workspace = createFilesystemWorkspace(writeFile);
		if (!workspace.filesystem) throw new Error('Expected test workspace to include a filesystem');
		workspace.filesystem.writeFiles = writeFiles;

		await setup(workspace, createSetupContext());

		// One batch for the setup files, one for the knowledge base.
		expect(writeFiles).toHaveBeenCalledTimes(2);
		expect(writeFiles.mock.calls[0][0].map(({ path }) => path).sort()).toEqual([
			'/home/daytona/workspace/.n8n-packages/manifest.json',
			'/home/daytona/workspace/build.mjs',
			'/home/daytona/workspace/node-types/index.txt',
			'/home/daytona/workspace/node-types/versions.json',
			'/home/daytona/workspace/package.json',
			'/home/daytona/workspace/tsconfig.json',
			'/home/daytona/workspace/workflow-diagnostics.mts',
		]);
		expect(writeFiles.mock.calls[1][0].length).toBeGreaterThan(0);
		expect(
			writeFiles.mock.calls[1][0].every(({ path }) =>
				path.startsWith('/home/daytona/workspace/knowledge-base/'),
			),
		).toBe(true);
		const singleWrites = writeFile.mock.calls.map(([path]) => path);
		expect(singleWrites).not.toContain('/home/daytona/workspace/package.json');
		expect(singleWrites).not.toContain('/home/daytona/workspace/node-types/index.txt');
	});

	it('writes the default node versions for the build', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue(null);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const written = new Map<string, string | Buffer>();
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async (path, content) => {
			await Promise.resolve();
			written.set(path, content);
		});
		const context = createSetupContext();
		const searchable = (node: Partial<SearchableNodeDescription>): SearchableNodeDescription => ({
			name: 'n8n-nodes-base.noOp',
			displayName: 'Node',
			description: '',
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			...node,
		});
		(context.nodeService.listSearchable as Mock).mockResolvedValue([
			searchable({ name: 'n8n-nodes-base.httpRequest', version: [4, 4.1, 4.2] }),
			searchable({ name: 'n8n-nodes-base.set', version: [3.4, 4], defaultVersion: 3.4 }),
			searchable({ name: 'n8n-nodes-community.thing', version: 2 }),
		]);

		await setup(createFilesystemWorkspace(writeFile), context);

		const root = '/home/daytona/workspace';
		expect(jsonParse(String(written.get(`${root}/node-types/versions.json`)))).toEqual({
			'n8n-nodes-base.httpRequest': 4.2,
			'n8n-nodes-base.set': 3.4,
			'n8n-nodes-community.thing': 2,
		});
		expect(written.has(`${root}/sdk-globals.d.ts`)).toBe(false);
		const buildScript = String(written.get(`${root}/build.mjs`));
		expect(buildScript).toContain("new URL('./node-types/versions.json', import.meta.url)");
		// The versions must be in place before the workflow file runs.
		expect(buildScript.indexOf('await registerDefaultNodeVersions();')).toBeGreaterThan(-1);
		expect(buildScript.indexOf('await registerDefaultNodeVersions();')).toBeLessThan(
			buildScript.indexOf('await import(filePath)'),
		);
		// The workflow file must import the SDK functions.
		expect(buildScript).not.toContain('globalThis');
	});

	it('skips the initialization marker read when the sandbox was just created', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue(null);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const workspace = createFilesystemWorkspace(vi.fn(async () => {}));
		workspace.sandbox = { ...workspace.sandbox, createdFreshSandbox: true };

		await expect(setup(workspace, createSetupContext())).resolves.toBe(true);

		const readPaths = readFileViaSandbox.mock.calls.map(([, path]) => path);
		expect(readPaths).not.toContain('/home/daytona/workspace/.sandbox-initialized');
	});

	it('reads the initialization marker when the sandbox was reattached', async () => {
		const runInSandbox: RunInSandboxMock = vi.fn();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
		readFileViaSandbox.mockResolvedValue('2024-01-01T00:00:00.000Z');
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const workspace = createFilesystemWorkspace(vi.fn(async () => {}));
		workspace.sandbox = { ...workspace.sandbox, createdFreshSandbox: false };

		await expect(setup(workspace, createSetupContext())).resolves.toBe(false);
	});

	it('always creates src/ and chunks/', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});
		const mkdir = vi.fn<(...args: [string, { recursive?: boolean }?]) => Promise<void>>(
			async () => {},
		);

		await setupSandboxWorkspace(createFilesystemWorkspace(writeFile, mkdir), createSetupContext());

		const mkdirPaths = mkdir.mock.calls.map(([path]) => path);
		expect(mkdirPaths).toEqual(
			expect.arrayContaining(['/home/daytona/workspace/src', '/home/daytona/workspace/chunks']),
		);
	});

	it('replaces a stale knowledge base in an initialized sandbox', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockImplementation(async (_workspace, path) => {
			await Promise.resolve();
			if (path === '/sandbox/.sandbox-initialized') {
				return '2024-01-01T00:00:00.000Z';
			}
			return null;
		});
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => await Promise.resolve());
		const readFile = vi.fn(async (path: string) => {
			if (path === '/sandbox/.sandbox-initialized') {
				return await Promise.resolve('2024-01-01T00:00:00.000Z');
			}
			return await Promise.reject(new Error(`ENOENT: ${path}`));
		});

		const initialized = await setupSandboxWorkspace(
			createLocalWorkspace(writeFile, undefined, readFile),
			createSetupContext(),
		);

		expect(initialized).toBe(false);
		expect(installCommandsFrom(runInSandbox)).toEqual([]);
		const writtenPaths = writeFile.mock.calls.map(([path]) => path);
		expect(writtenPaths).not.toContain('/sandbox/workflow-diagnostics.mts');
		expect(writtenPaths).toContain('/sandbox/knowledge-base/.manifest.json');
		expect(writtenPaths.some((p) => p.includes('/knowledge-base/templates/'))).toBe(false);
	});

	it('reads only the knowledge base manifest when the prebaked bundle matches', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const context = createSetupContext();
		const knowledgeBase = await buildKnowledgeBaseWorkspaceBundle({
			root: '/sandbox',
			logger: context.logger,
		});
		const files = new Map(knowledgeBase.files);
		files.set('/sandbox/.sandbox-initialized', '2024-01-01T00:00:00.000Z');
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => await Promise.resolve());
		const readFile = vi.fn(async (path: string) => {
			const content = files.get(path);
			if (content === undefined) return await Promise.reject(new Error(`ENOENT: ${path}`));
			return await Promise.resolve(content);
		});
		const verifiedBundles = new Map<string, string>();

		const initialized = await setupSandboxWorkspace(
			createLocalWorkspace(writeFile, undefined, readFile),
			context,
			{ verifiedBundles },
		);

		expect(initialized).toBe(false);
		expect(readFile.mock.calls.map(([path]) => path)).toEqual([
			'/sandbox/.sandbox-initialized',
			knowledgeBase.manifestPath,
		]);
		expect(writeFile).not.toHaveBeenCalled();
		expect(verifiedBundles.get(knowledgeBase.manifestPath)).toBe(knowledgeBase.contentHash);
	});

	it.each(['mkdir', 'writeFile'])(
		'returns setup failure while another %s operation is pending',
		async (operation) => {
			const slowOperation = createDeferredPromise();
			const error = new Error('first operation failed');
			const runInSandbox: RunInSandboxMock = vi.fn();
			runInSandbox.mockRejectedValue(error);
			const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn();
			readFileViaSandbox.mockResolvedValue(null);
			const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
			const writeFile = vi.fn<
				(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
			>(async (path) => {
				if (operation !== 'writeFile') return;
				if (path.endsWith('/package.json')) throw error;
				if (path.endsWith('/tsconfig.json')) await slowOperation.promise;
			});
			const mkdir = vi.fn<(...args: [string, { recursive?: boolean }?]) => Promise<void>>(
				async (path) => {
					if (operation !== 'mkdir') return;
					if (path.endsWith('/src')) throw error;
					if (path.endsWith('/chunks')) await slowOperation.promise;
				},
			);
			let rejected = false;
			const outcome = setup(
				createFilesystemWorkspace(writeFile, mkdir),
				createSetupContext(),
			).catch((failure: unknown) => {
				rejected = true;
				return failure;
			});
			try {
				await vi.waitFor(() => expect(rejected).toBe(true));
				expect(await outcome).toMatchObject({ step: 'write-workspace-files' });
				if (operation === 'mkdir') {
					expect(mkdir.mock.calls.some(([path]) => path.endsWith('/chunks'))).toBe(true);
				} else {
					expect(writeFile.mock.calls.some(([path]) => path.endsWith('/tsconfig.json'))).toBe(true);
				}
			} finally {
				slowOperation.resolve();
				await outcome;
			}
		},
	);

	it('does not write the initialized marker when npm install fails', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockResolvedValue({ exitCode: 1, stdout: '', stderr: 'install failed' });
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});

		await expect(
			setupSandboxWorkspace(createFilesystemWorkspace(writeFile), createSetupContext()),
		).rejects.toThrow('Sandbox npm install failed');

		expect(writeFile.mock.calls).not.toContainEqual([
			'/home/daytona/workspace/.sandbox-initialized',
			expect.any(String),
			{ recursive: true },
		]);
	});

	it('installs from the npm cache on the Daytona provider', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});

		await setupSandboxWorkspace(
			createFilesystemWorkspace(writeFile, undefined, 'daytona'),
			createSetupContext(),
		);

		// The snapshot bake runs the same pinned package.json, so the cached packument
		// always resolves the pinned SDK version.
		expect(installCommandsFrom(runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-offline',
		]);
	});

	it('refreshes registry metadata on the n8n-sandbox provider', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});

		await setupSandboxWorkspace(
			createFilesystemWorkspace(writeFile, undefined, 'n8n-sandbox'),
			createSetupContext(),
		);

		// The image cache can lag the pinned SDK version, so revalidate up front.
		expect(installCommandsFrom(runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
		]);
	});

	it('does not retry the install on a provider that already refreshes metadata', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockImplementation(async (_workspace, command) => {
			await Promise.resolve();
			if (command.startsWith('npm install')) {
				return { exitCode: 1, stdout: '', stderr: 'npm error code ETARGET' };
			}
			return { exitCode: 0, stdout: '', stderr: '' };
		});
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});

		await expect(
			setupSandboxWorkspace(
				createFilesystemWorkspace(writeFile, undefined, 'n8n-sandbox'),
				createSetupContext(),
			),
		).rejects.toThrow('Sandbox npm install failed');

		expect(installCommandsFrom(runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
		]);
	});

	it('retries npm install with fresh registry metadata when the cached install fails', async () => {
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		// Only the cache-first attempt fails, the way a packument too old to resolve the
		// pinned SDK version does.
		runInSandbox.mockImplementation(async (_workspace, command) => {
			await Promise.resolve();
			if (command.startsWith('npm install') && command.includes('--prefer-offline')) {
				return { exitCode: 1, stdout: '', stderr: 'npm error code ETARGET' };
			}
			return { exitCode: 0, stdout: '', stderr: '' };
		});
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});

		const initialized = await setupSandboxWorkspace(
			createFilesystemWorkspace(writeFile),
			createSetupContext(),
		);

		expect(initialized).toBe(true);
		expect(installCommandsFrom(runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-offline',
			'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
		]);
		const retriedCommand = runInSandbox.mock.calls
			.map(([, command]) => command)
			.findLast((command) => command.startsWith('npm install'));
		expect(retriedCommand).toContain('.sandbox-initialized');
	});

	it('does not retry the install when the step budget is already spent', async () => {
		let clock = 0;
		vi.spyOn(Date, 'now').mockImplementation(() => clock);
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		// The sandbox terminates a command at its own timeout and reports that as a
		// non-zero exit code, so a timed-out attempt looks the same as a failed one.
		runInSandbox.mockImplementation(async (_workspace, command) => {
			await Promise.resolve();
			if (command.startsWith('npm install')) {
				clock += 180_000;
				return { exitCode: 124, stdout: '', stderr: 'command timed out' };
			}
			return { exitCode: 0, stdout: '', stderr: '' };
		});
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		const setupSandboxWorkspace = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			readFileViaSandbox,
		);
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});

		await expect(
			setupSandboxWorkspace(createFilesystemWorkspace(writeFile), createSetupContext()),
		).rejects.toThrow('Sandbox npm install failed');

		expect(installCommandsFrom(runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-offline',
		]);
	});

	async function expectedWorkspaceFilesHash(): Promise<string> {
		const sdkBundle = buildWorkspaceSdkBundle([
			{
				filename: 'n8n-workflow-sdk-1.6.0.tgz',
				packageName: '@n8n/workflow-sdk',
				tarball: Buffer.from('sdk-tarball'),
			},
		]);
		return computeWorkspaceContentHash(
			new Map([
				['package.json', buildSnapshotPackageJson(sdkBundle.packages)],
				['tsconfig.json', TSCONFIG_JSON],
				['build.mjs', BUILD_MJS],
				[WORKFLOW_DIAGNOSTICS_FILENAME, await loadWorkflowDiagnosticsWorker()],
				[WORKSPACE_SDK_BUNDLE_MANIFEST_PATH, sdkBundle.manifestJson],
			]),
		);
	}

	function createVolumeSandboxFixture(
		manifest: Record<string, unknown> | string | null,
		onCommand?: (
			command: string,
			files: Map<string, string>,
		) => { exitCode: number; stdout: string; stderr: string } | undefined,
	) {
		const files = new Map<string, string>();
		if (manifest !== null) {
			files.set(
				'/mnt/assistant/.assistant-bundle-manifest.json',
				typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
			);
		}
		const readFile = vi.fn(async (filePath: string) => {
			const content = files.get(filePath);
			if (content === undefined) return await Promise.reject(new Error(`ENOENT: ${filePath}`));
			return await Promise.resolve(content);
		});
		const writeFile = vi.fn<
			(...args: [string, string | Buffer, { recursive?: boolean }?]) => Promise<void>
		>(async () => {});
		const writeFiles = vi.fn<
			(...args: [Array<{ path: string; content: string | Buffer }>]) => Promise<void>
		>(async () => {});
		const mkdir = vi.fn<(...args: [string, { recursive?: boolean }?]) => Promise<void>>(
			async () => {},
		);
		const runInSandbox: RunInSandboxMock = vi.fn(async (_workspace, command) => {
			await Promise.resolve();
			return onCommand?.(command, files) ?? { exitCode: 0, stdout: '', stderr: '' };
		});
		const readFileViaSandbox: ReadFileViaSandboxMock = vi.fn(
			async (_workspace, filePath) => await Promise.resolve(files.get(filePath) ?? null),
		);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(runInSandbox, readFileViaSandbox);
		const workspace: SandboxWorkspace = {
			filesystem: {
				provider: 'n8n-sandbox',
				basePath: PORTABLE_WORKSPACE_ROOT,
				readFile,
				writeFile,
				writeFiles,
				mkdir,
			},
			sandbox: {
				provider: 'n8n-sandbox',
				executeCommand: vi.fn().mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' }),
			},
		};
		return {
			readFile,
			writeFile,
			writeFiles,
			mkdir,
			runInSandbox,
			readFileViaSandbox,
			setup,
			workspace,
		};
	}

	async function createVolumeCopyFixture(knowledgeBaseRoot: string, context: InstanceAiContext) {
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const knowledgeBase = await buildKnowledgeBaseWorkspaceBundle({
			root: knowledgeBaseRoot,
			logger: context.logger,
		});
		const volumeKnowledgeBaseManifest = knowledgeBase.files.get(knowledgeBase.manifestPath);
		if (!volumeKnowledgeBaseManifest) {
			throw new Error('Expected knowledge base bundle to include a manifest');
		}
		const fixture = createVolumeSandboxFixture(
			{
				schemaVersion: 1,
				knowledgeBaseHash: knowledgeBase.contentHash,
				workspaceFilesHash,
			},
			(command, files) => {
				if (command.includes("cp -rT --no-preserve=mode '/mnt/assistant/knowledge-base'")) {
					files.set(
						`${PORTABLE_WORKSPACE_ROOT}/knowledge-base/.manifest.json`,
						volumeKnowledgeBaseManifest,
					);
				}
			},
		);
		return { fixture, knowledgeBase, workspaceFilesHash };
	}

	it('copies config files and knowledge base from the assistant volume and skips knowledge base writes when built for PORTABLE_WORKSPACE_ROOT', async () => {
		const context = createSetupContext();
		const { fixture, knowledgeBase, workspaceFilesHash } = await createVolumeCopyFixture(
			PORTABLE_WORKSPACE_ROOT,
			context,
		);
		const verifiedBundles = new Map<string, string>();

		await expect(fixture.setup(fixture.workspace, context, { verifiedBundles })).resolves.toBe(
			true,
		);

		expect(installCommandsFrom(fixture.runInSandbox)).toEqual([]);
		expect(fixture.mkdir).not.toHaveBeenCalled();
		expect(fixture.writeFile).not.toHaveBeenCalled();
		expect(fixture.writeFiles).toHaveBeenCalledTimes(1);
		// The volume holds no file that depends on the nodes of the instance.
		expect(fixture.writeFiles.mock.calls[0][0].map(({ path }) => path)).toEqual([
			`${PORTABLE_WORKSPACE_ROOT}/node-types/index.txt`,
			`${PORTABLE_WORKSPACE_ROOT}/node-types/versions.json`,
		]);
		expect(fixture.runInSandbox.mock.calls.map(([, command]) => command)).toEqual([
			[
				"test -d '/mnt/assistant/node_modules'",
				"test -d '/mnt/assistant/knowledge-base'",
				"test -d '/mnt/assistant/.n8n-packages'",
				'mkdir -p src chunks node-types',
				"cp -f --no-preserve=mode '/mnt/assistant/package.json' '/mnt/assistant/tsconfig.json' '/mnt/assistant/build.mjs' '/mnt/assistant/workflow-diagnostics.mts' .",
				"rm -rf '.knowledge-base.tmp'",
				"cp -rT --no-preserve=mode '/mnt/assistant/knowledge-base' '.knowledge-base.tmp'",
				"rm -rf 'knowledge-base'",
				"mv -T '.knowledge-base.tmp' 'knowledge-base'",
				'rm -rf node_modules',
				"ln -s '/mnt/assistant/node_modules' node_modules",
				"rm -rf '.n8n-packages'",
				"ln -s '/mnt/assistant/.n8n-packages' '.n8n-packages'",
				'date -u +%Y-%m-%dT%H:%M:%SZ > .sandbox-initialized',
			].join(' && '),
		]);
		expect(fixture.readFile.mock.calls.map(([readPath]) => readPath)).toEqual([
			`${PORTABLE_WORKSPACE_ROOT}/.sandbox-initialized`,
			'/mnt/assistant/.assistant-bundle-manifest.json',
			knowledgeBase.manifestPath,
		]);
		expect(verifiedBundles.get(knowledgeBase.manifestPath)).toBe(knowledgeBase.contentHash);
		expect(context.logger.info).toHaveBeenCalledWith(
			'Copied assistant shared volume; skipped npm install',
			{ mountPath: '/mnt/assistant', workspaceFilesHash },
		);
		expect(context.logger.warn).not.toHaveBeenCalled();
	});

	it('rewrites the knowledge base when the copied manifest was built for a different workspace root', async () => {
		const context = createSetupContext();
		const { fixture } = await createVolumeCopyFixture('/home/daytona/workspace', context);

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		expect(fixture.writeFiles).toHaveBeenCalledTimes(2);
		expect(fixture.writeFiles.mock.calls[0][0].map(({ path }) => path)).toEqual([
			`${PORTABLE_WORKSPACE_ROOT}/node-types/index.txt`,
			`${PORTABLE_WORKSPACE_ROOT}/node-types/versions.json`,
		]);
		expect(
			fixture.writeFiles.mock.calls[1][0].every(({ path }) =>
				path.startsWith(`${PORTABLE_WORKSPACE_ROOT}/knowledge-base/`),
			),
		).toBe(true);
		expect(fixture.writeFile.mock.calls.map(([writtenPath]) => writtenPath)).toEqual([
			`${PORTABLE_WORKSPACE_ROOT}/knowledge-base/.manifest.json`,
		]);
	});

	it('falls back to npm install and warns when the assistant volume manifest does not match', async () => {
		const context = createSetupContext();
		const expectedHash = await expectedWorkspaceFilesHash();
		const fixture = createVolumeSandboxFixture({
			schemaVersion: 1,
			workspaceFilesHash: 'stale-workspace-hash',
		});

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		expect(fixture.writeFiles.mock.calls[0][0].map(({ path }) => path).sort()).toEqual([
			`${PORTABLE_WORKSPACE_ROOT}/.n8n-packages/manifest.json`,
			`${PORTABLE_WORKSPACE_ROOT}/build.mjs`,
			`${PORTABLE_WORKSPACE_ROOT}/node-types/index.txt`,
			`${PORTABLE_WORKSPACE_ROOT}/node-types/versions.json`,
			`${PORTABLE_WORKSPACE_ROOT}/package.json`,
			`${PORTABLE_WORKSPACE_ROOT}/tsconfig.json`,
			`${PORTABLE_WORKSPACE_ROOT}/workflow-diagnostics.mts`,
		]);
		expect(installCommandsFrom(fixture.runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
		]);
		expect(context.logger.warn).toHaveBeenCalledWith(
			'Assistant shared volume manifest does not match; falling back to npm install',
			{
				mountPath: '/mnt/assistant',
				hashField: 'workspaceFilesHash',
				expected: expectedHash,
				actual: 'stale-workspace-hash',
			},
		);
	});

	it('falls back to npm install without warning when no assistant volume manifest exists', async () => {
		const context = createSetupContext();
		const fixture = createVolumeSandboxFixture(null);

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		expect(installCommandsFrom(fixture.runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
		]);
		expect(context.logger.warn).not.toHaveBeenCalled();
	});

	it('falls back to npm install without warning when reading the assistant volume manifest fails', async () => {
		const context = createSetupContext();
		const fixture = createVolumeSandboxFixture(null);
		fixture.readFileViaSandbox.mockImplementation(async (_workspace, filePath) =>
			filePath === '/mnt/assistant/.assistant-bundle-manifest.json'
				? await Promise.reject(new Error('sandbox unreachable'))
				: await Promise.resolve(null),
		);

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		expect(installCommandsFrom(fixture.runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
		]);
		expect(context.logger.warn).not.toHaveBeenCalled();
	});

	it.each([
		['is not valid JSON', 'not json'],
		['has another schema version', { schemaVersion: 2, workspaceFilesHash: 'any-hash' }],
	])(
		'falls back to npm install and warns without an actual hash when the manifest %s',
		async (_name, manifest) => {
			const context = createSetupContext();
			const expectedHash = await expectedWorkspaceFilesHash();
			const fixture = createVolumeSandboxFixture(manifest);

			await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

			expect(installCommandsFrom(fixture.runInSandbox)).toEqual([
				'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
			]);
			expect(context.logger.warn).toHaveBeenCalledWith(
				'Assistant shared volume manifest does not match; falling back to npm install',
				{
					mountPath: '/mnt/assistant',
					hashField: 'workspaceFilesHash',
					expected: expectedHash,
					actual: null,
				},
			);
		},
	);

	it('writes the node catalog through the sandbox when the workspace has no filesystem', async () => {
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const fixture = createVolumeSandboxFixture({ schemaVersion: 1, workspaceFilesHash });
		const workspace: SandboxWorkspace = { sandbox: fixture.workspace.sandbox };

		await expect(fixture.setup(workspace, createSetupContext())).resolves.toBe(true);

		const commands = fixture.runInSandbox.mock.calls.map(([, command]) => command);
		expect(commands).toContain("write '/home/daytona/workspace/node-types/index.txt'");
		expect(commands).toContain("write '/home/daytona/workspace/node-types/versions.json'");
		expect(installCommandsFrom(fixture.runInSandbox)).toEqual([]);
		expect(fixture.writeFiles).not.toHaveBeenCalled();
	});

	const isCopyAssistantVolumeCommand = (command: string) =>
		command.startsWith("test -d '/mnt/assistant/node_modules' && ");
	const cleanUpAssistantVolumeCopyCommand =
		"rm -f .sandbox-initialized && if [ -L 'node_modules' ]; then rm -f 'node_modules'; fi && if [ -L '.n8n-packages' ]; then rm -f '.n8n-packages'; fi && rm -rf '.knowledge-base.tmp'";
	const installAndWriteMarkerCommand =
		'npm install --ignore-scripts --no-audit --no-fund --prefer-online && date -u +%Y-%m-%dT%H:%M:%SZ > .sandbox-initialized';
	const volumeFallbackWarning =
		'Failed to set up the workspace from the assistant shared volume; falling back to npm install';

	function writtenPaths(
		writeFiles: ReturnType<typeof createVolumeSandboxFixture>['writeFiles'],
	): string[] {
		return writeFiles.mock.calls.flatMap(([entries]) => entries.map(({ path }) => path));
	}

	it('cleans up and falls back to npm install when copying from the assistant volume fails', async () => {
		const context = createSetupContext();
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const fixture = createVolumeSandboxFixture(
			{ schemaVersion: 1, workspaceFilesHash },
			(command) =>
				isCopyAssistantVolumeCommand(command)
					? { exitCode: 1, stdout: '', stderr: 'cp: cannot stat /mnt/assistant/build.mjs' }
					: undefined,
		);

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		const commands = fixture.runInSandbox.mock.calls.map(([, command]) => command);
		expect(commands).toHaveLength(3);
		expect(isCopyAssistantVolumeCommand(commands[0])).toBe(true);
		expect(commands.slice(1)).toEqual([
			cleanUpAssistantVolumeCopyCommand,
			installAndWriteMarkerCommand,
		]);
		expect(fixture.runInSandbox.mock.calls[1][2]).toEqual({ cwd: PORTABLE_WORKSPACE_ROOT });
		expect(context.logger.debug).not.toHaveBeenCalledWith(
			'Failed to clean up the assistant shared volume copy',
			expect.anything(),
		);
		expect(writtenPaths(fixture.writeFiles)).toContain(`${PORTABLE_WORKSPACE_ROOT}/package.json`);
		expect(context.logger.warn).toHaveBeenCalledTimes(1);
		expect(context.logger.warn).toHaveBeenCalledWith(volumeFallbackWarning, {
			mountPath: '/mnt/assistant',
			step: 'copy-assistant-volume',
			error:
				'Sandbox workspace setup failed during copy-assistant-volume: Failed to copy assistant shared volume: cp: cannot stat /mnt/assistant/build.mjs',
		});
		expect(context.logger.info).not.toHaveBeenCalledWith(
			'Copied assistant shared volume; skipped npm install',
			expect.anything(),
		);
	});

	it('logs the exit code when copying from the assistant volume fails without output', async () => {
		const context = createSetupContext();
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const fixture = createVolumeSandboxFixture(
			{ schemaVersion: 1, workspaceFilesHash },
			(command) =>
				isCopyAssistantVolumeCommand(command) ? { exitCode: 1, stdout: '', stderr: '' } : undefined,
		);

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		expect(context.logger.warn).toHaveBeenCalledWith(
			volumeFallbackWarning,
			expect.objectContaining({ error: expect.stringContaining('(exit code 1)') }),
		);
	});

	it('logs at most 500 characters of the volume copy error', async () => {
		const context = createSetupContext();
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const fixture = createVolumeSandboxFixture(
			{ schemaVersion: 1, workspaceFilesHash },
			(command) =>
				isCopyAssistantVolumeCommand(command)
					? { exitCode: 1, stdout: '', stderr: 'cp: cannot create regular file\n'.repeat(100) }
					: undefined,
		);

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		const [, warning] = vi.mocked(context.logger.warn).mock.calls[0];
		expect(warning?.error).toHaveLength(500);
	});

	it('cleans up and falls back to npm install when materializing the knowledge base fails after the volume copy', async () => {
		const context = createSetupContext();
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const knowledgeBaseManifestWrite = `write '${PORTABLE_WORKSPACE_ROOT}/knowledge-base/.manifest.json'`;
		const fixture = createVolumeSandboxFixture(
			{ schemaVersion: 1, workspaceFilesHash },
			(command) =>
				command === knowledgeBaseManifestWrite
					? { exitCode: 1, stdout: '', stderr: 'no space left on device' }
					: undefined,
		);
		fixture.writeFile.mockRejectedValueOnce(new Error('no space left on device'));

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		const commands = fixture.runInSandbox.mock.calls.map(([, command]) => command);
		expect(commands).toHaveLength(4);
		expect(isCopyAssistantVolumeCommand(commands[0])).toBe(true);
		expect(commands.slice(1)).toEqual([
			knowledgeBaseManifestWrite,
			cleanUpAssistantVolumeCopyCommand,
			installAndWriteMarkerCommand,
		]);
		expect(writtenPaths(fixture.writeFiles)).toContain(`${PORTABLE_WORKSPACE_ROOT}/package.json`);
		expect(context.logger.warn).toHaveBeenCalledWith(
			volumeFallbackWarning,
			expect.objectContaining({ step: 'materialize-knowledge-base' }),
		);
	});

	it('falls back to npm install when cleaning up the failed volume copy fails', async () => {
		const context = createSetupContext();
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const fixture = createVolumeSandboxFixture(
			{ schemaVersion: 1, workspaceFilesHash },
			(command) => {
				if (isCopyAssistantVolumeCommand(command)) {
					return { exitCode: 1, stdout: '', stderr: 'cp: cannot stat /mnt/assistant/build.mjs' };
				}
				if (command === cleanUpAssistantVolumeCopyCommand) {
					return { exitCode: 1, stdout: '', stderr: 'rm: cannot remove node_modules' };
				}
				return undefined;
			},
		);

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		expect(context.logger.debug).toHaveBeenCalledWith(
			'Failed to clean up the assistant shared volume copy',
			{ error: 'exit code 1: rm: cannot remove node_modules' },
		);
		expect(installCommandsFrom(fixture.runInSandbox)).toEqual([
			'npm install --ignore-scripts --no-audit --no-fund --prefer-online',
		]);
	});

	it('rejects when npm install fails after falling back from the assistant volume', async () => {
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const fixture = createVolumeSandboxFixture(
			{ schemaVersion: 1, workspaceFilesHash },
			(command) =>
				isCopyAssistantVolumeCommand(command) || command.startsWith('npm install')
					? { exitCode: 1, stdout: '', stderr: 'failed' }
					: undefined,
		);

		await expect(fixture.setup(fixture.workspace, createSetupContext())).rejects.toMatchObject({
			step: 'install-dependencies',
		});
	});

	it('reuses a prebaked Daytona workspace without overwriting package.json or running npm install', async () => {
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const files = new Map<string, string | Buffer>([
			[
				`${PORTABLE_WORKSPACE_ROOT}/.assistant-bundle-manifest.json`,
				JSON.stringify({ schemaVersion: 1, workspaceFilesHash }),
			],
		]);
		const writeFile = vi.fn(async (filePath: string, content: string | Buffer) => {
			files.set(filePath, content);
		});
		const writeFiles = vi.fn(async (entries: Array<{ path: string; content: string | Buffer }>) => {
			for (const entry of entries) files.set(entry.path, entry.content);
		});
		const readFile = vi.fn(async (filePath: string) => {
			const content = files.get(filePath);
			if (content === undefined) return await Promise.reject(new Error(`ENOENT: ${filePath}`));
			return await Promise.resolve(content);
		});
		const runInSandbox: RunInSandboxMock = vi.fn(
			async () => await Promise.resolve({ exitCode: 0, stdout: '', stderr: '' }),
		);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			vi.fn(async () => await Promise.resolve(null)),
		);
		const workspace: SandboxWorkspace = {
			sandbox: { provider: 'daytona', exec: vi.fn() } as unknown as SandboxWorkspace['sandbox'],
			filesystem: {
				basePath: PORTABLE_WORKSPACE_ROOT,
				mkdir: vi.fn(async () => {}),
				writeFile,
				writeFiles,
				readFile,
			} as unknown as SandboxWorkspace['filesystem'],
		};

		await expect(setup(workspace, createSetupContext())).resolves.toBe(true);

		expect(installCommandsFrom(runInSandbox)).toEqual([]);
		expect(files.has(`${PORTABLE_WORKSPACE_ROOT}/package.json`)).toBe(false);
		expect(files.has(`${PORTABLE_WORKSPACE_ROOT}/node-types/index.txt`)).toBe(true);
		// The baked image holds no file that depends on the nodes of the instance.
		expect(files.has(`${PORTABLE_WORKSPACE_ROOT}/node-types/versions.json`)).toBe(true);
		expect(
			runInSandbox.mock.calls.some(([, command]) => command.includes('.sandbox-initialized')),
		).toBe(true);
	});

	it('uploads host SDK tarballs when a prebaked Daytona workspace manifest does not match', async () => {
		const files = new Map<string, string | Buffer>([
			[
				`${PORTABLE_WORKSPACE_ROOT}/.assistant-bundle-manifest.json`,
				JSON.stringify({ schemaVersion: 1, workspaceFilesHash: 'stale0000000' }),
			],
		]);
		const writeFile = vi.fn(async (filePath: string, content: string | Buffer) => {
			files.set(filePath, content);
		});
		const writeFiles = vi.fn(async (entries: Array<{ path: string; content: string | Buffer }>) => {
			for (const entry of entries) files.set(entry.path, entry.content);
		});
		const readFile = vi.fn(async (filePath: string) => {
			const content = files.get(filePath);
			if (content === undefined) return await Promise.reject(new Error(`ENOENT: ${filePath}`));
			return await Promise.resolve(content);
		});
		const runInSandbox: RunInSandboxMock = vi.fn(
			async () => await Promise.resolve({ exitCode: 0, stdout: '', stderr: '' }),
		);
		const setup = loadSetupSandboxWorkspaceWithFsMocks(
			runInSandbox,
			vi.fn(async () => await Promise.resolve(null)),
		);
		const workspace: SandboxWorkspace = {
			sandbox: { provider: 'daytona', exec: vi.fn() } as unknown as SandboxWorkspace['sandbox'],
			filesystem: {
				basePath: PORTABLE_WORKSPACE_ROOT,
				mkdir: vi.fn(async () => {}),
				writeFile,
				writeFiles,
				readFile,
			} as unknown as SandboxWorkspace['filesystem'],
		};
		const context = createSetupContext();

		await expect(setup(workspace, context)).resolves.toBe(true);

		expect(
			files.get(`${PORTABLE_WORKSPACE_ROOT}/.n8n-packages/n8n-workflow-sdk-1.6.0.tgz`),
		).toEqual(Buffer.from('sdk-tarball'));
		expect(String(files.get(`${PORTABLE_WORKSPACE_ROOT}/package.json`))).toContain(
			'file:.n8n-packages/n8n-workflow-sdk-1.6.0.tgz',
		);
		expect(
			runInSandbox.mock.calls.some(([, command]) =>
				command.startsWith(
					'rm -rf node_modules package-lock.json && npm install --ignore-scripts --no-audit --no-fund --prefer-offline',
				),
			),
		).toBe(true);
		expect(context.logger.warn).toHaveBeenCalledWith(
			'Prebaked Daytona workspace manifest does not match; reinstalling from host bundle',
			expect.objectContaining({ actual: 'stale0000000' }),
		);
	});

	it('falls back to npm install without copying the volume or cleaning up when writing the node catalog fails', async () => {
		const context = createSetupContext();
		const workspaceFilesHash = await expectedWorkspaceFilesHash();
		const catalogWriteCommand = `write '${PORTABLE_WORKSPACE_ROOT}/node-types/index.txt'`;
		const fixture = createVolumeSandboxFixture(
			{ schemaVersion: 1, workspaceFilesHash },
			(command) =>
				command === catalogWriteCommand
					? { exitCode: 1, stdout: '', stderr: 'write fallback failed' }
					: undefined,
		);
		fixture.writeFiles.mockRejectedValueOnce(new Error('archive upload failed'));
		fixture.writeFile.mockRejectedValueOnce(new Error('file write failed'));

		await expect(fixture.setup(fixture.workspace, context)).resolves.toBe(true);

		expect(fixture.runInSandbox.mock.calls.map(([, command]) => command)).toEqual([
			catalogWriteCommand,
			installAndWriteMarkerCommand,
		]);
		expect(writtenPaths(fixture.writeFiles)).toContain(`${PORTABLE_WORKSPACE_ROOT}/package.json`);
		expect(context.logger.warn).toHaveBeenCalledTimes(1);
		expect(context.logger.warn).toHaveBeenCalledWith(
			'Failed to write the node catalog; skipping the assistant shared volume and falling back to npm install',
			expect.objectContaining({ mountPath: '/mnt/assistant', step: 'write-workspace-files' }),
		);
	});

	it('retries packing linked workspace packages after a null pack result', async () => {
		const utilsTarball = Buffer.from('utils');
		const workflowTarball = Buffer.from('workflow');
		const sdkTarball = Buffer.from('sdk');
		const packSandboxLinkedWorkspacePackages = vi
			.fn()
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce([
				{
					filename: 'n8n-utils.tgz',
					tarball: utilsTarball,
					version: '1.41.0',
					packageName: '@n8n/utils',
					packagePath: '/host/utils',
				},
				{
					filename: 'n8n-workflow.tgz',
					tarball: workflowTarball,
					version: '2.32.0',
					packageName: 'n8n-workflow',
					packagePath: '/host/workflow',
				},
				{
					filename: 'workflow-sdk.tgz',
					tarball: sdkTarball,
					version: '1.0.0',
					packageName: '@n8n/workflow-sdk',
					packagePath: '/host/sdk',
				},
			]);
		const runInSandbox: RunInSandboxMock =
			vi.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>();
		runInSandbox.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
		const linkWorkspaceSdkIfEnabled = await loadLinkWorkspaceSdkWithMocks(
			packSandboxLinkedWorkspacePackages,
			runInSandbox,
		);
		const writeFile = vi.fn<(...args: [string, Buffer, { recursive?: boolean }?]) => Promise<void>>(
			async () => {},
		);
		const workspace = {
			filesystem: {
				provider: 'daytona',
				writeFile,
			},
			sandbox: {
				executeCommand: vi.fn().mockResolvedValue({
					exitCode: 0,
					stdout: '',
					stderr: '',
				}),
			},
		} as unknown as SandboxWorkspace;

		const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
		await expect(linkWorkspaceSdkIfEnabled(workspace, '/workspace', logger)).rejects.toThrow(
			'workspace packages could not be packed',
		);
		await linkWorkspaceSdkIfEnabled(workspace, '/workspace', logger);

		expect(packSandboxLinkedWorkspacePackages).toHaveBeenCalledTimes(2);
		expect(writeFile).toHaveBeenCalledWith('/workspace/n8n-utils.tgz', utilsTarball, {
			recursive: true,
		});
		expect(writeFile).toHaveBeenCalledWith('/workspace/n8n-workflow.tgz', workflowTarball, {
			recursive: true,
		});
		expect(writeFile).toHaveBeenCalledWith('/workspace/workflow-sdk.tgz', sdkTarball, {
			recursive: true,
		});
		expect(runInSandbox).toHaveBeenCalledWith(
			workspace,
			expect.stringContaining(
				"npm install '/workspace/n8n-utils.tgz' '/workspace/n8n-workflow.tgz' '/workspace/workflow-sdk.tgz'",
			),
			'/workspace',
		);
	});

	it('reports the install output when the tarball install fails', async () => {
		const packSandboxLinkedWorkspacePackages = vi.fn().mockResolvedValue([
			{
				filename: 'workflow-sdk.tgz',
				tarball: Buffer.from('sdk'),
				version: '1.0.0',
				packageName: '@n8n/workflow-sdk',
				packagePath: '/host/sdk',
			},
		]);
		const npmError = 'npm error notarget No matching version found for nanoid@3.3.18.';
		const runInSandbox: RunInSandboxMock = vi
			.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>()
			// Daytona returns all command output in stdout.
			.mockResolvedValue({ exitCode: 1, stdout: npmError, stderr: '' });
		const linkWorkspaceSdkIfEnabled = await loadLinkWorkspaceSdkWithMocks(
			packSandboxLinkedWorkspacePackages,
			runInSandbox,
		);
		const workspace = {
			filesystem: { provider: 'daytona', writeFile: vi.fn(async () => {}) },
			sandbox: {},
		} as unknown as SandboxWorkspace;
		const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };

		await expect(linkWorkspaceSdkIfEnabled(workspace, '/workspace', logger)).rejects.toThrow(
			`Failed to install workspace package tarballs (exit code 1): ${npmError}`,
		);
		expect(logger.error).toHaveBeenCalledWith(
			'Failed to link workspace packages into sandbox',
			expect.objectContaining({
				exitCode: 1,
				command: expect.stringContaining(
					"npm install '/workspace/workflow-sdk.tgz' --no-save --force",
				),
				output: npmError,
			}),
		);
	});

	it('keeps the end of long install output with stderr last', async () => {
		const packSandboxLinkedWorkspacePackages = vi.fn().mockResolvedValue([
			{
				filename: 'workflow-sdk.tgz',
				tarball: Buffer.from('sdk'),
				version: '1.0.0',
				packageName: '@n8n/workflow-sdk',
				packagePath: '/host/sdk',
			},
		]);
		const stdout = 'npm http fetch GET 200 https://registry.npmjs.org/pkg\n'.repeat(200);
		const stderr = 'npm error notarget No matching version found for nanoid@3.3.18.';
		const runInSandbox: RunInSandboxMock = vi
			.fn<
				(
					...args: [SandboxWorkspace, string, string?]
				) => Promise<{ exitCode: number; stdout: string; stderr: string }>
			>()
			.mockResolvedValue({ exitCode: 1, stdout, stderr });
		const linkWorkspaceSdkIfEnabled = await loadLinkWorkspaceSdkWithMocks(
			packSandboxLinkedWorkspacePackages,
			runInSandbox,
		);
		const workspace = {
			filesystem: { provider: 'local', writeFile: vi.fn(async () => {}) },
			sandbox: {},
		} as unknown as SandboxWorkspace;
		const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };

		await expect(linkWorkspaceSdkIfEnabled(workspace, '/workspace', logger)).rejects.toThrow(
			stderr,
		);
		const { output } = logger.error.mock.calls[0][1] as { output: string };
		const expectedTail = `${stdout}\n${stderr}`.trim().slice(-4000);
		expect(output).toBe(`…${expectedTail}`);
	});
});

describe('isSandboxWorkspaceInitialized', () => {
	function workspaceWithFiles(files: Map<string, string>) {
		const readFileViaSandbox: ReadFileViaSandboxMock =
			vi.fn<(...args: [SandboxWorkspace, string]) => Promise<string | null>>();
		readFileViaSandbox.mockResolvedValue(null);
		loadSetupSandboxWorkspaceWithFsMocks(vi.fn(), readFileViaSandbox);
		const readFile = vi.fn(async (path: string) => {
			const content = files.get(path);
			if (content === undefined) return await Promise.reject(new Error(`ENOENT: ${path}`));
			return await Promise.resolve(content);
		});
		return createLocalWorkspace(vi.fn(), undefined, readFile);
	}

	it('returns true when the setup marker exists', async () => {
		const workspace = workspaceWithFiles(
			new Map([['/sandbox/.sandbox-initialized', '2024-01-01T00:00:00.000Z']]),
		);

		await expect(isSandboxWorkspaceInitialized(workspace)).resolves.toBe(true);
	});

	it('returns false when the setup marker is missing', async () => {
		const workspace = workspaceWithFiles(new Map());

		await expect(isSandboxWorkspaceInitialized(workspace)).resolves.toBe(false);
	});
});

describe('formatNodeCatalogLine', () => {
	let formatNodeCatalogLine: FormatNodeCatalogLine;

	beforeAll(async () => {
		vi.doUnmock('../sandbox-fs');
		packWorkspaceSdkMockState.isEnabled = false;
		vi.resetModules();
		({ formatNodeCatalogLine } = await import('../sandbox-setup.js'));
	});

	it('should format a basic node with a string version', () => {
		const node: SearchableNodeDescription = {
			name: 'n8n-nodes-base.httpRequest',
			displayName: 'HTTP Request',
			description: 'Makes an HTTP request and returns the response data',
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
		};

		const result = formatNodeCatalogLine(node);

		expect(result).toBe(
			'n8n-nodes-base.httpRequest | HTTP Request | Makes an HTTP request and returns the response data | v1',
		);
	});

	it('should pick the last element when version is an array', () => {
		const node: SearchableNodeDescription = {
			name: 'n8n-nodes-base.slack',
			displayName: 'Slack',
			description: 'Send messages to Slack',
			version: [1, 2, 3],
			inputs: ['main'],
			outputs: ['main'],
		};

		const result = formatNodeCatalogLine(node);

		expect(result).toBe('n8n-nodes-base.slack | Slack | Send messages to Slack | v3');
	});

	it('should append aliases when codex.alias is present and non-empty', () => {
		const node: SearchableNodeDescription = {
			name: 'n8n-nodes-base.gmail',
			displayName: 'Gmail',
			description: 'Send and receive emails via Gmail',
			version: 2,
			inputs: ['main'],
			outputs: ['main'],
			codex: { alias: ['email', 'google mail'] },
		};

		const result = formatNodeCatalogLine(node);

		expect(result).toBe(
			'n8n-nodes-base.gmail | Gmail | Send and receive emails via Gmail | v2 | aliases: email, google mail',
		);
	});

	it('should not append aliases when codex.alias is an empty array', () => {
		const node: SearchableNodeDescription = {
			name: 'n8n-nodes-base.set',
			displayName: 'Set',
			description: 'Sets values on items',
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			codex: { alias: [] },
		};

		const result = formatNodeCatalogLine(node);

		expect(result).toBe('n8n-nodes-base.set | Set | Sets values on items | v1');
	});

	it('should not append aliases when codex is present but alias is undefined', () => {
		const node: SearchableNodeDescription = {
			name: 'n8n-nodes-base.noOp',
			displayName: 'No Operation',
			description: 'Does nothing',
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			codex: {},
		};

		const result = formatNodeCatalogLine(node);

		expect(result).toBe('n8n-nodes-base.noOp | No Operation | Does nothing | v1');
	});

	it('should handle pipe characters in description (documents current behavior)', () => {
		// The pipe character in the description is not escaped, which means
		// the catalog line becomes ambiguous when parsed by splitting on " | ".
		// This test documents the current behavior.
		const node: SearchableNodeDescription = {
			name: 'n8n-nodes-base.ifNode',
			displayName: 'IF',
			description: 'Route items based on true | false condition',
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
		};

		const result = formatNodeCatalogLine(node);

		expect(result).toBe(
			'n8n-nodes-base.ifNode | IF | Route items based on true | false condition | v1',
		);

		// Splitting on ' | ' yields 5 parts instead of 4 due to unescaped pipe in description
		const parts = result.split(' | ');
		expect(parts).toHaveLength(5);
	});

	it('should handle a single-element version array', () => {
		const node: SearchableNodeDescription = {
			name: 'n8n-nodes-base.code',
			displayName: 'Code',
			description: 'Run custom JavaScript code',
			version: [2],
			inputs: ['main'],
			outputs: ['main'],
		};

		const result = formatNodeCatalogLine(node);

		expect(result).toBe('n8n-nodes-base.code | Code | Run custom JavaScript code | v2');
	});
});

describe('formatNodeVersions', () => {
	let formatNodeVersions: FormatNodeVersions;

	beforeAll(async () => {
		vi.doUnmock('../sandbox-fs');
		packWorkspaceSdkMockState.isEnabled = false;
		vi.resetModules();
		({ formatNodeVersions } = await import('../sandbox-setup.js'));
	});

	const searchable = (
		name: string,
		version: number | number[],
		defaultVersion?: number,
	): SearchableNodeDescription => ({
		name,
		displayName: name,
		description: '',
		version,
		...(defaultVersion !== undefined ? { defaultVersion } : {}),
		inputs: ['main'],
		outputs: ['main'],
	});

	it('uses the default version when it is not the highest version', () => {
		const content = formatNodeVersions([
			searchable('n8n-nodes-base.set', [1, 2]),
			searchable('n8n-nodes-base.set', [3, 3.4, 4], 3.4),
			searchable('n8n-nodes-base.code', [1, 2], 1),
		]);

		expect(jsonParse(content)).toEqual({ 'n8n-nodes-base.set': 3.4, 'n8n-nodes-base.code': 1 });
	});

	it('uses the highest version when the default version is not a version of the node', () => {
		const content = formatNodeVersions([searchable('n8n-nodes-base.set', [3, 3.4], 9)]);

		expect(jsonParse(content)).toEqual({ 'n8n-nodes-base.set': 3.4 });
	});

	it('maps a node type without a default version to its highest version', () => {
		const content = formatNodeVersions([
			searchable('n8n-nodes-base.httpRequest', [4.2, 4, 4.1]),
			searchable('n8n-nodes-base.noOp', 1),
			searchable('@n8n/n8n-nodes-langchain.agent', [3, 3.1]),
		]);

		expect(jsonParse(content)).toEqual({
			'n8n-nodes-base.httpRequest': 4.2,
			'n8n-nodes-base.noOp': 1,
			'@n8n/n8n-nodes-langchain.agent': 3.1,
		});
	});

	it('uses the highest version of all descriptions of a versioned node', () => {
		const content = formatNodeVersions([
			searchable('n8n-nodes-base.set', [3, 3.4]),
			searchable('n8n-nodes-base.set', [1, 2]),
		]);

		expect(jsonParse(content)).toEqual({ 'n8n-nodes-base.set': 3.4 });
	});

	it('leaves out a node that has no version', () => {
		expect(jsonParse(formatNodeVersions([searchable('n8n-nodes-base.broken', [])]))).toEqual({});
	});

	it('writes one node type on each line', () => {
		const content = formatNodeVersions([
			searchable('n8n-nodes-base.noOp', 1),
			searchable('n8n-nodes-base.set', 3.4),
		]);

		expect(content.split('\n')).toEqual([
			'{',
			' "n8n-nodes-base.noOp": 1,',
			' "n8n-nodes-base.set": 3.4',
			'}',
		]);
	});
});
