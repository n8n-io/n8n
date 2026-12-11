const { packWorkspaceSdkMockState, resolveMockWorkspaceRoot, sandboxFsMockState } = vi.hoisted(
	() => ({
		packWorkspaceSdkMockState: {
			isEnabled: false,
			packSandboxLinkedWorkspacePackages: vi.fn(),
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

import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { jsonParse } from 'n8n-workflow';
import type { Mock } from 'vitest';

import { makeBuilderTemplatesTarGz } from '../../knowledge-base/__tests__/builder-templates-archive.fixtures';
import { buildKnowledgeBaseWorkspaceBundle } from '../../knowledge-base/materialize-knowledge-base';
import type { InstanceAiContext, SearchableNodeDescription } from '../../types';
import type { BuilderTemplatesBundle } from '../builder-templates-service';
import type { SandboxWorkspace } from '../sandbox-fs';
import {
	isSandboxWorkspaceInitialized,
	setupSandboxWorkspace,
	type formatNodeCatalogLine as formatNodeCatalogLineFunction,
	type formatNodeVersions as formatNodeVersionsFunction,
} from '../sandbox-setup';
import { SDK_GLOBAL_NAMES, SDK_GLOBALS_DTS, TSCONFIG_JSON } from '../sandbox-typescript';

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

function createSetupContext(
	templatesBundle: BuilderTemplatesBundle | null = null,
): InstanceAiContext {
	return {
		logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
		nodeService: {
			listSearchable: vi.fn().mockResolvedValue([]),
		},
		workflowService: {
			list: vi.fn().mockResolvedValue({ workflows: [], total: 0, totalInScope: 0 }),
			get: vi.fn(),
		},
		...(templatesBundle
			? {
					templatesService: {
						getBundle: vi.fn().mockResolvedValue(templatesBundle),
						getVersion: vi.fn().mockReturnValue(templatesBundle.version),
					},
				}
			: {}),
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

	describe('SDK preparation', () => {
		// The workflow file reports what it sees when it is imported.
		const REPORTING_WORKFLOW = `const seen = {
  registered: globalThis.registeredVersions ?? null,
  node: typeof node,
  workflow: typeof workflow,
  nodeJson: typeof nodeJson,
};
export default {
  validate: () => ({ errors: [], warnings: [{ code: 'SEEN', message: JSON.stringify(seen) }] }),
  toJSON: () => ({ name: 'wf', nodes: [], connections: {} }),
};
`;
		const SDK_WITH_VERSIONS = `export const SDK_IMPORTABLE_FUNCTIONS = ['node', 'nodeJson'];
export function node() {}
export function workflow() {}
export function registerNodeVersions(versions) { globalThis.registeredVersions = versions; }
export function validateWorkflowBuilder() { return { lint: [] }; }
`;

		async function seenByWorkflowFile(sdkSource: string): Promise<unknown> {
			await writeFile(join(dir, 'workflow.mjs'), REPORTING_WORKFLOW);
			const result = await runBuild(sdkSource);
			expect(result.success).toBe(true);
			const [warning] = result.warnings as Array<{ message: string }>;
			return jsonParse(warning.message);
		}

		it('registers node versions and sets SDK globals before it imports the workflow file', async () => {
			await mkdir(join(dir, 'node-types'));
			await writeFile(
				join(dir, 'node-types', 'versions.json'),
				JSON.stringify({ 'n8n-nodes-base.set': 3.4 }),
			);

			expect(await seenByWorkflowFile(SDK_WITH_VERSIONS)).toEqual({
				registered: { 'n8n-nodes-base.set': 3.4 },
				node: 'function',
				// `workflow` is a global also when the SDK list does not have it.
				workflow: 'function',
				// The SDK lists this name and does not export it.
				nodeJson: 'undefined',
			});
		});

		it('still builds when the versions file is missing or is not JSON', async () => {
			const withoutVersions = { registered: null, node: 'function', workflow: 'function' };
			expect(await seenByWorkflowFile(SDK_WITH_VERSIONS)).toMatchObject(withoutVersions);

			await mkdir(join(dir, 'node-types'));
			await writeFile(join(dir, 'node-types', 'versions.json'), '{ not json');
			expect(await seenByWorkflowFile(SDK_WITH_VERSIONS)).toMatchObject(withoutVersions);
		});

		it('still builds with an SDK that has no version registry and no list of functions', async () => {
			await mkdir(join(dir, 'node-types'));
			await writeFile(join(dir, 'node-types', 'versions.json'), JSON.stringify({ a: 1 }));

			expect(
				await seenByWorkflowFile(
					'export function workflow() {}\nexport function validateWorkflowBuilder() { return { lint: [] }; }\n',
				),
			).toEqual({
				registered: null,
				node: 'undefined',
				workflow: 'function',
				nodeJson: 'undefined',
			});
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
		'builds a compact workflow file that has no import line and no node versions',
		async () => {
			await writeVersions({
				'n8n-nodes-base.manualTrigger': 1,
				'n8n-nodes-base.httpRequest': 4.2,
				'n8n-nodes-base.if': 2.2,
				'@n8n/n8n-nodes-langchain.agent': 3,
				'@n8n/n8n-nodes-langchain.lmChatOpenAi': 1.2,
				'n8n-nodes-community.thing': 7,
			});

			const output = await build(`const start = trigger('manualTrigger', 'Start');
const fetchData = node('httpRequest', 'Fetch Data', { url: 'https://example.com' });
const check = ifElse('Check', {
  conditions: [{ leftValue: expr('{{ $json.ok }}'), rightValue: true, operator: { type: 'boolean', operation: 'equals' } }],
});
const model = languageModel('langchain.lmChatOpenAi', 'Model');
const agent = node('langchain.agent', 'Agent', { text: 'Hello' }, { subnodes: { model } });
const custom = node('n8n-nodes-community.thing', 'Custom');
export default workflow('Compact')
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
		'still builds a workflow file that has an import line and explicit versions',
		async () => {
			// No versions file: an older sandbox does not have one.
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

			const output = await build(`const start = trigger('manualTrigger', 'Start');
const unknown = node('n8n-nodes-community.unknown', 'Unknown');
export default workflow('Unknown').add(start).to(unknown);
`);

			expect(output.success).toBe(false);
			expect(output.errors?.join('\n')).toContain(
				"cannot find the latest version of node type 'n8n-nodes-community.unknown'",
			);
		},
		BUILD_TIMEOUT_MS,
	);
});

describe('SDK globals for the sandbox', () => {
	it('declares each global with the type of the SDK export of the same name', async () => {
		const sdk: Record<string, unknown> = await import('@n8n/workflow-sdk');

		expect(SDK_GLOBAL_NAMES).toEqual(expect.arrayContaining(['workflow', 'node', 'trigger']));
		for (const name of SDK_GLOBAL_NAMES) {
			expect(typeof sdk[name], name).toBe('function');
			expect(SDK_GLOBALS_DTS).toContain(
				`declare const ${name}: typeof import('@n8n/workflow-sdk').${name};`,
			);
		}
		// An import or an export would make the file a module, and its declarations local.
		expect(SDK_GLOBALS_DTS).not.toMatch(/^\s*(import|export)\s/m);
	});

	it('includes the declaration file in the sandbox tsconfig', () => {
		expect(jsonParse<{ include: string[] }>(TSCONFIG_JSON).include).toContain('sdk-globals.d.ts');
	});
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

		expect(writeFiles).toHaveBeenCalledTimes(1);
		expect(writeFiles.mock.calls[0][0].map(({ path }) => path).sort()).toEqual([
			'/home/daytona/workspace/build.mjs',
			'/home/daytona/workspace/node-types/index.txt',
			'/home/daytona/workspace/node-types/versions.json',
			'/home/daytona/workspace/package.json',
			'/home/daytona/workspace/sdk-globals.d.ts',
			'/home/daytona/workspace/tsconfig.json',
			'/home/daytona/workspace/workflow-diagnostics.mts',
		]);
		const singleWrites = writeFile.mock.calls.map(([path]) => path);
		expect(singleWrites).not.toContain('/home/daytona/workspace/package.json');
		expect(singleWrites).not.toContain('/home/daytona/workspace/node-types/index.txt');
	});

	it('writes the latest node versions and the SDK global declarations for the build', async () => {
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
			searchable({ name: 'n8n-nodes-community.thing', version: 2 }),
		]);

		await setup(createFilesystemWorkspace(writeFile), context);

		const root = '/home/daytona/workspace';
		expect(jsonParse(String(written.get(`${root}/node-types/versions.json`)))).toEqual({
			'n8n-nodes-base.httpRequest': 4.2,
			'n8n-nodes-community.thing': 2,
		});
		expect(written.get(`${root}/sdk-globals.d.ts`)).toBe(SDK_GLOBALS_DTS);
		expect(written.get(`${root}/tsconfig.json`)).toBe(TSCONFIG_JSON);
		const buildScript = String(written.get(`${root}/build.mjs`));
		expect(buildScript).toContain("new URL('./node-types/versions.json', import.meta.url)");
		expect(buildScript).toContain('registerNodeVersions(');
		expect(buildScript).toContain("read('SDK_IMPORTABLE_FUNCTIONS')");
		// The versions and the globals must be in place before the workflow file runs.
		expect(buildScript.indexOf('await prepareSdk();')).toBeGreaterThan(-1);
		expect(buildScript.indexOf('await prepareSdk();')).toBeLessThan(
			buildScript.indexOf('await import(filePath)'),
		);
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

	it('upgrades the knowledge base when sandbox was initialized before templates existed', async () => {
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

		const bundle: BuilderTemplatesBundle = {
			archive: makeBuilderTemplatesTarGz([{ name: 'example-workflow.ts', content: 'export {}' }]),
			version: 'test-sha',
		};
		const initialized = await setupSandboxWorkspace(
			createLocalWorkspace(writeFile, undefined, readFile),
			createSetupContext(bundle),
		);

		expect(initialized).toBe(false);
		expect(installCommandsFrom(runInSandbox)).toEqual([]);
		const writtenPaths = writeFile.mock.calls.map(([path]) => path);
		expect(writtenPaths).not.toContain('/sandbox/workflow-diagnostics.mts');
		expect(writtenPaths.some((p) => p.includes('/knowledge-base/templates/'))).toBe(true);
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

	it('materializes knowledge-base templates on the local provider when a bundle is available', async () => {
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

		const bundle: BuilderTemplatesBundle = {
			archive: makeBuilderTemplatesTarGz([{ name: 'example-workflow.ts', content: 'export {}' }]),
			version: 'test-sha',
		};
		await setupSandboxWorkspace(createLocalWorkspace(writeFile), createSetupContext(bundle));

		const writtenPaths = writeFile.mock.calls.map(([path]) => path);
		expect(writtenPaths.some((p) => p.includes('/knowledge-base/templates/'))).toBe(true);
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

	const searchable = (name: string, version: number | number[]): SearchableNodeDescription => ({
		name,
		displayName: name,
		description: '',
		version,
		inputs: ['main'],
		outputs: ['main'],
	});

	it('maps each node type to its highest version', () => {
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
