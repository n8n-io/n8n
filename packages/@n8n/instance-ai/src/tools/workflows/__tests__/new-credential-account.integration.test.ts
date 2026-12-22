/**
 * Round trip of a workflow source through the sandbox build script, the source
 * compiler and the credential resolver. Checks which credential each node gets
 * when the builder names different accounts of one credential type.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { InstanceAiContext } from '../../../types';
import { runInSandbox } from '../../../workspace/sandbox-fs';
import { BUILD_MJS } from '../../../workspace/sandbox-setup';
import { resolveCredentials, type CredentialMap } from '../resolve-credentials';
import { compileWorkflowSource } from '../workflow-source-compiler';

const sandbox = vi.hoisted(() => ({ root: '' }));

vi.mock('@n8n/agents/sandbox', () => ({
	getWorkspaceRoot: vi.fn(async () => await Promise.resolve(sandbox.root)),
}));

// Run the build script on this machine instead of in a remote sandbox.
vi.mock('../../../workspace/sandbox-fs', () => ({
	escapeSingleQuotes: (value: string) => value.replace(/'/g, "'\\''"),
	runInSandbox: vi.fn(async (_workspace: unknown, command: string) => {
		const filePath = /build\.mjs '(.+)'$/.exec(command)?.[1] ?? '';
		const stdout = execFileSync(process.execPath, ['build.mjs', filePath], {
			cwd: sandbox.root,
			encoding: 'utf8',
		});
		return await Promise.resolve({ exitCode: 0, stdout, stderr: '' });
	}),
}));

const TWO_WORKSPACES_SOURCE = `import { workflow, node, trigger, newCredential } from '@n8n/workflow-sdk';

const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
const postToA = node({
	type: 'n8n-nodes-base.slack',
	version: 2.3,
	config: { name: 'Post to A', parameters: {}, credentials: { slackApi: newCredential('Workspace A', 'cred-1') } },
});
const postToB = node({
	type: 'n8n-nodes-base.slack',
	version: 2.3,
	config: { name: 'Post to B', parameters: {}, credentials: { slackApi: newCredential('Workspace B') } },
});

export default workflow('wf-1', 'Two workspaces').add(start).to(postToA).to(postToB);
`;

function makeContext(): InstanceAiContext {
	return {
		userId: 'user-1',
		workflowService: {},
		credentialService: {},
		nodeService: {},
		dataTableService: {},
		executionService: {},
		workspace: { sandbox: {} },
		logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
	} as unknown as InstanceAiContext;
}

const workspaceACredentialOnly: CredentialMap = new Map([
	['slackApi', [{ id: 'cred-1', name: 'Workspace A', type: 'slackApi' }]],
]);

describe('a build with two accounts of one credential type', () => {
	beforeEach(async () => {
		sandbox.root = await mkdtemp(join(tmpdir(), 'instance-ai-new-credential-'));
		const sdkPackageJson = require.resolve('@n8n/workflow-sdk/package.json');
		await mkdir(join(sandbox.root, 'node_modules', '@n8n'), { recursive: true });
		await symlink(
			dirname(sdkPackageJson),
			join(sandbox.root, 'node_modules', '@n8n', 'workflow-sdk'),
		);
		await writeFile(join(sandbox.root, 'build.mjs'), BUILD_MJS);
		await writeFile(join(sandbox.root, 'workflow.ts'), TWO_WORKSPACES_SOURCE);
	});

	afterEach(async () => {
		await rm(sandbox.root, { recursive: true, force: true });
	});

	it('leaves the node that names another account for setup', async () => {
		const compiled = await compileWorkflowSource(makeContext(), 'workflow.ts', '');
		if (!compiled.success) throw new Error(compiled.errors.join('\n'));

		const result = await resolveCredentials(
			compiled.workflow,
			undefined,
			makeContext(),
			workspaceACredentialOnly,
			undefined,
			undefined,
			compiled.newCredentialNames,
		);

		const credentialsByNode = Object.fromEntries(
			compiled.workflow.nodes.map((node) => [node.name, node.credentials]),
		);
		expect(credentialsByNode['Post to A']).toEqual({
			slackApi: { id: 'cred-1', name: 'Workspace A' },
		});
		expect(credentialsByNode['Post to B']).toEqual({});
		expect(result.mockedCredentialsByNode).toEqual({ 'Post to B': ['slackApi'] });
	});

	it('reads node names that match object members as plain names', async () => {
		const stdout =
			'{"success":true,"workflow":{"name":"wf","nodes":[],"connections":{}},"warnings":[],' +
			'"newCredentialNames":{"__proto__":{"slackApi":"Workspace B"},"constructor":{"slackApi":"Workspace C"}}}';
		vi.mocked(runInSandbox).mockResolvedValueOnce({ exitCode: 0, stdout, stderr: '' });

		try {
			const compiled = await compileWorkflowSource(makeContext(), 'workflow.ts', '');
			if (!compiled.success) throw new Error(compiled.errors.join('\n'));

			expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain('slackApi');
			expect(Object.getOwnPropertyNames(Object)).not.toContain('slackApi');
			expect(Object.entries(compiled.newCredentialNames ?? {})).toEqual([
				['__proto__', { slackApi: 'Workspace B' }],
				['constructor', { slackApi: 'Workspace C' }],
			]);
		} finally {
			Reflect.deleteProperty(Object.prototype, 'slackApi');
			Reflect.deleteProperty(Object, 'slackApi');
		}
	});
});
