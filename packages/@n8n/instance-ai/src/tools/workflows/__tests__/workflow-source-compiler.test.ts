import { getWorkspaceRoot } from '@n8n/agents/sandbox';
import {
	node,
	trigger,
	validateWorkflow,
	workflow as workflowBuilder,
	type IDataObject,
	type WorkflowJSON,
} from '@n8n/workflow-sdk';

import type { InstanceAiContext } from '../../../types';
import { runInSandbox } from '../../../workspace/sandbox-fs';
import { downgradeUnchangedNodeBlockers } from '../workflow-node-diff';
import { compileWorkflowSource } from '../workflow-source-compiler';
import { partitionWarnings } from '../workflow-validation-warnings';

vi.mock('@n8n/agents/sandbox', () => ({
	getWorkspaceRoot: vi.fn(async () => await Promise.resolve('/home/daytona/workspace')),
}));

// Keep the real builder: the JSON path borrows its layout to fill missing node positions.
vi.mock('@n8n/workflow-sdk', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/workflow-sdk')>()),
	validateWorkflow: vi.fn(() => ({ errors: [], warnings: [] })),
}));

vi.mock('../../../workspace/sandbox-fs', () => ({
	escapeSingleQuotes: (value: string) => value.replace(/'/g, "'\\''"),
	runInSandbox: vi.fn(),
}));

function makeContext(overrides: Partial<InstanceAiContext> = {}): InstanceAiContext {
	return {
		userId: 'user-1',
		workflowService: {},
		credentialService: {},
		nodeService: {},
		dataTableService: {},
		executionService: {},
		workspace: { sandbox: {} },
		logger: { warn: vi.fn(), debug: vi.fn() },
		...overrides,
	} as unknown as InstanceAiContext;
}

describe('compileWorkflowSource', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(validateWorkflow).mockReturnValue({ valid: true, errors: [], warnings: [] });
	});

	it('preserves node attribution for SDK and host findings on an unchanged node', async () => {
		const sdk = await vi.importActual<typeof import('@n8n/workflow-sdk')>('@n8n/workflow-sdk');
		vi.mocked(validateWorkflow).mockImplementationOnce(sdk.validateWorkflow);
		const saved: WorkflowJSON = {
			name: 'Scoped edit',
			nodes: [
				{
					id: 'start',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'fetch',
					name: 'Fetch record',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: [200, 0],
					parameters: {
						url: 'https://example.test/records',
						authentication: 'genericCredentialType',
						genericAuthType: 'httpHeaderAuth',
						sendHeaders: true,
						headerParameters: { parameters: [{ name: 'apikey', value: 'example-key' }] },
						options: { timeout: 1000 },
					},
					credentials: { httpHeaderAuth: { id: 'header-1', name: 'Request header' } },
				},
				{
					id: 'compose',
					name: 'Compose',
					type: 'n8n-nodes-base.code',
					typeVersion: 2,
					position: [400, 0],
					parameters: { mode: 'runOnceForEachItem', jsCode: 'return { json: $json };' },
				},
				{
					id: 'switch',
					name: 'Spare route',
					type: 'n8n-nodes-base.switch',
					typeVersion: 3.2,
					position: [200, 300],
					parameters: { mode: 'rules', rules: { values: [] }, options: {} },
				},
			],
			connections: {
				Start: { main: [[{ node: 'Fetch record', type: 'main', index: 0 }]] },
				'Fetch record': { main: [[{ node: 'Compose', type: 'main', index: 0 }]] },
			},
		};
		const built = structuredClone(saved);
		built.nodes[2].parameters = {
			mode: 'runOnceForEachItem',
			jsCode: 'return { json: { ...$json, updated: true } };',
		};
		const builder = workflowBuilder.fromJSON(built);
		const graphValidation = builder.validate();
		vi.mocked(runInSandbox).mockResolvedValueOnce({
			exitCode: 0,
			stdout: JSON.stringify({
				success: true,
				workflow: builder.toJSON({ tidyUp: false }),
				warnings: [...graphValidation.errors, ...graphValidation.warnings],
			}),
			stderr: '',
		});

		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/scoped.workflow.ts',
			'sandbox source',
		);

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.warnings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: 'HARDCODED_CREDENTIALS',
					nodeName: 'Fetch record',
					parameterPath: 'headerParameters.parameters[apikey]',
				}),
				expect.objectContaining({ code: 'SWITCH_NO_OUTPUT_CONNECTIONS', nodeName: 'Spare route' }),
			]),
		);
		const classified = partitionWarnings(
			downgradeUnchangedNodeBlockers(result.warnings, result.workflow, saved),
		);
		expect(classified.blocking).toEqual([]);
		expect(classified.informational).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'HARDCODED_CREDENTIALS', severity: 'informational' }),
				expect.objectContaining({
					code: 'SWITCH_NO_OUTPUT_CONNECTIONS',
					severity: 'informational',
				}),
			]),
		);
	});

	it('parses WorkflowJSON sources in process without sandbox execution', async () => {
		const workflow = {
			name: 'JSON workflow',
			nodes: [
				{
					id: 'manual-1',
					name: 'Manual Trigger',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0] as [number, number],
				},
			],
			connections: {},
		};
		const context = makeContext();

		const result = await compileWorkflowSource(
			context,
			'src/workflows/json.workflow.json',
			JSON.stringify(workflow),
		);

		expect(result).toMatchObject({
			success: true,
			compiler: 'workflow-json',
			workflow,
		});
		expect(runInSandbox).not.toHaveBeenCalled();
		expect(validateWorkflow).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'JSON workflow' }),
			expect.objectContaining({ strictMode: true }),
		);
	});

	it('strips null top-level node keys and coerces parameters to an object', async () => {
		const workflow = {
			name: 'JSON workflow',
			nodes: [
				{
					id: 'http-1',
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: [0, 0] as [number, number],
					parameters: null,
					credentials: null,
					webhookId: null,
					notes: null,
				},
				{
					id: 'slack-1',
					name: 'Slack',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.2,
					position: [200, 0] as [number, number],
					parameters: {},
					credentials: {
						slackApi: { id: null, name: 'Slack account' },
					},
				},
			],
			connections: {},
		};
		const context = makeContext();

		const result = await compileWorkflowSource(
			context,
			'src/workflows/json.workflow.json',
			JSON.stringify(workflow),
		);

		expect(result.success).toBe(true);
		if (!result.success) return;

		const httpNode = result.workflow.nodes[0];
		expect(httpNode).not.toHaveProperty('credentials');
		expect(httpNode).not.toHaveProperty('webhookId');
		expect(httpNode).not.toHaveProperty('notes');
		expect(httpNode?.parameters).toEqual({});

		const slackNode = result.workflow.nodes[1];
		expect(slackNode?.credentials).toEqual({
			slackApi: { id: null, name: 'Slack account' },
		});
	});

	it('strips null top-level node keys from sandbox build output', async () => {
		const workflow = {
			name: 'TS workflow',
			nodes: [
				{
					id: 'manual-1',
					name: 'Manual Trigger',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
					credentials: null,
					webhookId: null,
				},
			],
			connections: {},
		};
		vi.mocked(runInSandbox).mockResolvedValue({
			exitCode: 0,
			stdout: JSON.stringify({ success: true, workflow, warnings: [] }),
			stderr: '',
		});

		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/main.workflow.ts',
			'workflow source',
		);

		expect(result.success).toBe(true);
		if (!result.success) return;

		const node = result.workflow.nodes[0];
		expect(node).not.toHaveProperty('credentials');
		expect(node).not.toHaveProperty('webhookId');
	});

	it('runs TypeScript workflow sources through the sandbox tsx build runner', async () => {
		const workflow = {
			name: 'TS workflow',
			nodes: [
				{
					id: 'manual-1',
					name: 'Manual Trigger',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
				},
			],
			connections: {},
		};
		vi.mocked(runInSandbox).mockResolvedValue({
			exitCode: 0,
			stdout: `tsx warning\n${JSON.stringify({
				success: true,
				workflow,
				warnings: [{ code: 'DISCONNECTED_NODE', message: 'Node is disconnected' }],
			})}`,
			stderr: '',
		});
		vi.mocked(validateWorkflow).mockReturnValue({
			valid: false,
			errors: [
				{
					code: 'INVALID_PARAMETER',
					message: 'Bad parameter',
					nodeName: 'Manual Trigger',
					severity: 'error',
				},
			],
			warnings: [],
		});
		const context = makeContext();

		const result = await compileWorkflowSource(
			context,
			'src/workflows/main.workflow.ts',
			'workflow source',
		);

		expect(getWorkspaceRoot).toHaveBeenCalledWith(context.workspace);
		expect(runInSandbox).toHaveBeenCalledWith(
			context.workspace,
			"node --import tsx build.mjs '/home/daytona/workspace/src/workflows/main.workflow.ts'",
			{ cwd: '/home/daytona/workspace', abortSignal: undefined },
		);
		expect(result).toMatchObject({
			success: true,
			compiler: 'sandbox-tsx',
			workflow,
			warnings: [
				{ code: 'DISCONNECTED_NODE', message: 'Node is disconnected' },
				{
					code: 'INVALID_PARAMETER',
					message: 'Bad parameter',
					nodeName: 'Manual Trigger',
				},
			],
		});
	});

	it('returns a code-fixable failure when sandbox output cannot be parsed', async () => {
		vi.mocked(runInSandbox).mockResolvedValue({
			exitCode: 1,
			stdout: 'not json',
			stderr: 'compile failed',
		});

		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/main.workflow.ts',
			'workflow source',
		);

		expect(result).toMatchObject({
			success: false,
			reason: 'workflow_source_sandbox_failed',
			editable: true,
			errors: ['Failed to execute workflow file in sandbox (exit code 1).', 'compile failed'],
		});
	});

	it('returns non-editable failure when no sandbox workspace is available', async () => {
		const result = await compileWorkflowSource(
			makeContext({ workspace: undefined }),
			'src/workflows/main.workflow.ts',
			'workflow source',
		);

		expect(result).toMatchObject({
			success: false,
			reason: 'workflow_source_sandbox_unavailable',
			editable: false,
		});
		expect(runInSandbox).not.toHaveBeenCalled();
	});

	it('rethrows AbortError from sandbox execution instead of converting to a build failure', async () => {
		const abortError = new Error('This operation was aborted');
		abortError.name = 'AbortError';
		vi.mocked(runInSandbox).mockRejectedValue(abortError);

		await expect(
			compileWorkflowSource(makeContext(), 'src/workflows/main.workflow.ts', 'workflow source'),
		).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('forwards abortSignal into the sandbox runner', async () => {
		const controller = new AbortController();
		vi.mocked(runInSandbox).mockResolvedValue({
			exitCode: 0,
			stdout: JSON.stringify({
				success: true,
				workflow: { name: 'TS workflow', nodes: [], connections: {} },
				warnings: [],
			}),
			stderr: '',
		});

		await compileWorkflowSource(
			makeContext(),
			'src/workflows/main.workflow.ts',
			'workflow source',
			controller.signal,
		);

		expect(runInSandbox).toHaveBeenCalledWith(expect.anything(), expect.any(String), {
			cwd: '/home/daytona/workspace',
			abortSignal: controller.signal,
		});
	});
});

describe('compileWorkflowSource > node positions in JSON sources', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(validateWorkflow).mockReturnValue({ valid: true, errors: [], warnings: [] });
	});

	// INS-1314 defect 3: the agent fell back to a hand-written .json file, whose nodes had no
	// position. The SDK source path lays nodes out on serialize; the JSON path did not, so the
	// save rejected every node with `nodes[N].position (invalid_type): Required`.
	it('gives every node a position when the JSON declares none', async () => {
		const workflow = {
			name: 'CRM Motor',
			nodes: [
				{
					id: 'trigger-1',
					name: 'Every Hour',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1.2,
					parameters: {},
				},
				{
					id: 'http-1',
					name: 'Fetch',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					parameters: { url: 'https://example.com' },
				},
				{
					id: 'code-1',
					name: 'Compute',
					type: 'n8n-nodes-base.code',
					typeVersion: 2,
					parameters: {},
				},
			],
			connections: {
				'Every Hour': { main: [[{ node: 'Fetch', type: 'main', index: 0 }]] },
				Fetch: { main: [[{ node: 'Compute', type: 'main', index: 0 }]] },
			},
		};

		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/crm-motor.workflow.json',
			JSON.stringify(workflow),
		);

		expect(result.success).toBe(true);
		if (!result.success) return;
		for (const node of result.workflow.nodes) {
			expect(node.position).toEqual([expect.any(Number), expect.any(Number)]);
		}
	});

	it('replaces a malformed position instead of padding it', async () => {
		// The builder treats any present position as explicit, so `[100]` survives its layout.
		// Left alone it reaches the save as `[100, undefined]`.
		const workflow = {
			name: 'Malformed',
			nodes: [
				{
					id: 'trigger-1',
					name: 'Every Hour',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1.2,
					position: [100],
					parameters: {},
				},
				{
					id: 'http-1',
					name: 'Fetch',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: ['200', 0],
					parameters: { url: 'https://example.com' },
				},
			],
			connections: {
				'Every Hour': { main: [[{ node: 'Fetch', type: 'main', index: 0 }]] },
			},
		};

		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/malformed.workflow.json',
			JSON.stringify(workflow),
		);

		expect(result.success).toBe(true);
		if (!result.success) return;
		for (const node of result.workflow.nodes) {
			expect(node.position).toEqual([expect.any(Number), expect.any(Number)]);
		}
	});

	it('leaves positions the JSON already declares untouched', async () => {
		const workflow = {
			name: 'Positioned',
			nodes: [
				{
					id: 'trigger-1',
					name: 'Every Hour',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1.2,
					position: [-420, 96] as [number, number],
					parameters: {},
				},
				{
					id: 'http-1',
					name: 'Fetch',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					parameters: { url: 'https://example.com' },
				},
			],
			connections: {
				'Every Hour': { main: [[{ node: 'Fetch', type: 'main', index: 0 }]] },
			},
		};

		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/positioned.workflow.json',
			JSON.stringify(workflow),
		);

		expect(result.success).toBe(true);
		if (!result.success) return;
		const [trigger, fetch] = result.workflow.nodes;
		expect(trigger.position).toEqual([-420, 96]);
		expect(fetch.position).toEqual([expect.any(Number), expect.any(Number)]);
	});

	it('still gives every node a position when the builder cannot lay the workflow out', async () => {
		// The builder can reject a workflow the save would accept. Without a fallback the
		// node reached the save positionless and failed there for the wrong reason.
		const layout = vi.spyOn(workflowBuilder, 'fromJSON').mockImplementation(() => {
			throw new Error('cannot import this workflow');
		});
		const workflow = {
			name: 'Unlayoutable',
			nodes: [
				{
					id: 'trigger-1',
					name: 'Every Hour',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1.2,
					parameters: {},
				},
			],
			connections: {},
		};

		try {
			const result = await compileWorkflowSource(
				makeContext(),
				'src/workflows/unlayoutable.workflow.json',
				JSON.stringify(workflow),
			);

			expect(result.success).toBe(true);
			if (!result.success) return;
			expect(result.workflow.nodes[0].position).toEqual([expect.any(Number), expect.any(Number)]);
		} finally {
			layout.mockRestore();
		}
	});
});

describe('compileWorkflowSource > node positions in TypeScript sources', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(validateWorkflow).mockReturnValue({ valid: true, errors: [], warnings: [] });
	});

	// The sandbox lays this row out as if Writer were a plain node, because no tool is wired.
	const sandboxWorkflow = (): WorkflowJSON => ({
		name: 'Briefing',
		nodes: [
			{
				id: 's',
				name: 'Start',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
			},
			{ id: 'w', name: 'Writer', type: 'test.writer', typeVersion: 1, position: [224, 0] },
			{ id: 'e', name: 'Email', type: 'n8n-nodes-base.noOp', typeVersion: 1, position: [448, 0] },
			{
				id: 'n',
				name: 'Note',
				type: 'n8n-nodes-base.stickyNote',
				typeVersion: 1,
				position: [0, -200],
			},
		],
		connections: {
			Start: { main: [[{ node: 'Writer', type: 'main', index: 0 }]] },
			Writer: { main: [[{ node: 'Email', type: 'main', index: 0 }]] },
		},
	});
	const compileWithWriterInputs = async (
		inputs: string[],
		extraNode?: WorkflowJSON['nodes'][number],
	) => {
		const workflow = sandboxWorkflow();
		if (extraNode) workflow.nodes.push(extraNode);
		vi.mocked(runInSandbox).mockResolvedValue({
			exitCode: 0,
			stdout: JSON.stringify({ success: true, workflow, warnings: [] }),
			stderr: '',
		});
		const nodeTypesProvider = {
			getByNameAndVersion: (type: string) => {
				if (type === 'test.writer')
					return { description: { properties: [], inputs, outputs: ['main'] } };
				throw new Error(`Unknown node type: ${type}`);
			},
		};
		const result = await compileWorkflowSource(
			makeContext({ nodeTypesProvider } as unknown as Partial<InstanceAiContext>),
			'src/workflows/main.workflow.ts',
			'workflow source',
		);
		if (!result.success) throw new Error('compile failed');
		return new Map(result.workflow.nodes.map((node) => [node.name, node]));
	};

	it('lays the nodes out again when a node type declares an unwired port', async () => {
		// The Tools port makes the canvas draw Writer 224 wide.
		const nodes = await compileWithWriterInputs(['main', 'ai_tool']);

		expect(nodes.get('Email')?.position[0]).toBeGreaterThan(
			(nodes.get('Writer')?.position[0] ?? 0) + 224,
		);
		expect(nodes.get('Note')?.position).toEqual([0, -200]);
	});

	it('keeps a sticky note around the nodes it wrapped when the nodes move', async () => {
		// The note wraps Writer and Email in the sandbox layout, with a 24 px margin.
		const nodes = await compileWithWriterInputs(['main', 'ai_tool'], {
			id: 'g',
			name: 'Group',
			type: 'n8n-nodes-base.stickyNote',
			typeVersion: 1,
			position: [200, -80],
			parameters: { width: 368, height: 200 },
		});

		const group = nodes.get('Group');
		const writer = nodes.get('Writer');
		const email = nodes.get('Email');
		expect(group?.position).toEqual([
			(writer?.position[0] ?? 0) - 24,
			(writer?.position[1] ?? 0) - 80,
		]);
		// Writer is drawn 224 wide and Email 96 wide, so the note grows to keep the margin.
		expect(group?.parameters).toEqual({
			width: (email?.position[0] ?? 0) + 96 + 24 - (group?.position[0] ?? 0),
			height: 200,
		});
	});

	it('keeps an unnamed sticky note around the nodes it wrapped', async () => {
		const nodes = await compileWithWriterInputs(['main', 'ai_tool'], {
			id: 'g',
			type: 'n8n-nodes-base.stickyNote',
			typeVersion: 1,
			position: [200, -80],
			parameters: { width: 368, height: 200 },
		});

		const email = nodes.get('Email');
		const group = [...nodes.values()].find((node) => node.id === 'g');
		expect(group?.parameters?.width).toBe(
			(email?.position[0] ?? 0) + 96 + 24 - (group?.position[0] ?? 0),
		);
	});

	it('keeps the sandbox layout when the node types give the same sizes', async () => {
		const nodes = await compileWithWriterInputs(['main']);

		expect([...nodes.values()].map((node) => node.position)).toEqual(
			sandboxWorkflow().nodes.map((node) => node.position),
		);
	});
});

describe('compileWorkflowSource credential resolution', () => {
	const hosts = [
		{ type: 'stripeApi', hosts: ['api.stripe.com'] },
		{ type: 'facebookGraphApi', hosts: ['graph.facebook.com'] },
		{ type: 'whatsAppApi', hosts: ['graph.facebook.com'] },
		{ type: 'githubApi', hosts: ['api.github.com'] },
	];

	function contextWithHosts(overrides = {}) {
		return makeContext({
			credentialService: { listHttpCredentialHosts: async () => await Promise.resolve(hosts) },
			...overrides,
		} as unknown as Partial<InstanceAiContext>);
	}

	function httpWorkflow(
		parameters: Record<string, unknown>,
		credentials?: Record<string, { id: string; name: string }>,
	) {
		return {
			name: 'HTTP workflow',
			nodes: [
				{
					id: 'http-1',
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: [0, 0] as [number, number],
					parameters,
					...(credentials ? { credentials } : {}),
				},
			],
			connections: {},
		};
	}

	async function compileHttp(
		parameters: Record<string, unknown>,
		context = contextWithHosts(),
		credentials?: Record<string, { id: string; name: string }>,
	) {
		const result = await compileWorkflowSource(
			context,
			'src/workflows/http.workflow.json',
			JSON.stringify(httpWorkflow(parameters, credentials)),
		);
		if (!result.success) throw new Error('expected compile success');
		return result.warnings.filter((w) => w.code === 'PREFER_PREDEFINED_CREDENTIAL');
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(validateWorkflow).mockReturnValue({ valid: true, errors: [], warnings: [] });
	});

	it('warns when generic auth targets a host with a single predefined credential', async () => {
		const warnings = await compileHttp({
			authentication: 'genericCredentialType',
			genericAuthType: 'httpHeaderAuth',
			url: 'https://api.stripe.com/v1/charges',
		});

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toMatchObject({ nodeName: 'HTTP Request' });
		expect(warnings[0].message).toContain('stripeApi');
		expect(warnings[0].message).toContain('predefinedCredentialType');
	});

	it('lists candidates when the host maps to multiple predefined credentials', async () => {
		const warnings = await compileHttp({
			authentication: 'genericCredentialType',
			genericAuthType: 'httpHeaderAuth',
			url: 'https://graph.facebook.com/v19.0/me',
		});

		expect(warnings).toHaveLength(1);
		expect(warnings[0].message).toContain('facebookGraphApi');
		expect(warnings[0].message).toContain('whatsAppApi');
	});

	it('does not warn for a host with no predefined credential', async () => {
		const warnings = await compileHttp({
			authentication: 'genericCredentialType',
			genericAuthType: 'httpHeaderAuth',
			url: 'https://queue.fal.run/fal-ai/flux',
		});

		expect(warnings).toHaveLength(0);
	});

	it('does not warn when the node already uses a predefined credential', async () => {
		const warnings = await compileHttp({
			authentication: 'predefinedCredentialType',
			nodeCredentialType: 'stripeApi',
			url: 'https://api.stripe.com/v1/charges',
		});

		expect(warnings).toHaveLength(0);
	});

	describe('with a generic credential bound to the node', () => {
		const githubHeaderAuth = {
			authentication: 'genericCredentialType',
			genericAuthType: 'httpHeaderAuth',
			url: 'https://api.github.com/repos/n8n-io/n8n/issues',
		};
		const contextWithCredentials = () =>
			contextWithHosts({
				credentialService: {
					listHttpCredentialHosts: async () => await Promise.resolve(hosts),
					list: async () =>
						await Promise.resolve([
							{ id: 'gh-header', name: 'GitHub token header', type: 'httpHeaderAuth' },
						]),
				},
			});

		it('reports the finding as informational when the credential exists', async () => {
			const warnings = await compileHttp(githubHeaderAuth, contextWithCredentials(), {
				httpHeaderAuth: { id: 'gh-header', name: 'GitHub token header' },
			});

			expect(warnings).toEqual([
				expect.objectContaining({ nodeName: 'HTTP Request', severity: 'informational' }),
			]);
		});

		it('keeps the finding blocking when the user has no such credential', async () => {
			const warnings = await compileHttp(githubHeaderAuth, contextWithCredentials(), {
				httpHeaderAuth: { id: 'unknown-id', name: 'Guessed credential' },
			});

			expect(warnings).toHaveLength(1);
			expect(warnings[0].severity).not.toBe('informational');
		});

		it('keeps the finding blocking for a node without a credential', async () => {
			const warnings = await compileHttp(githubHeaderAuth, contextWithCredentials());

			expect(warnings).toHaveLength(1);
			expect(warnings[0].severity).not.toBe('informational');
		});
	});

	it('is a no-op when the credential service cannot list hosts', async () => {
		const warnings = await compileHttp(
			{
				authentication: 'genericCredentialType',
				genericAuthType: 'httpHeaderAuth',
				url: 'https://api.stripe.com/v1/charges',
			},
			makeContext(),
		);

		expect(warnings).toHaveLength(0);
	});
});

describe('compileWorkflowSource > Slack Block Kit shape', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(validateWorkflow).mockReturnValue({ valid: true, errors: [], warnings: [] });
	});

	async function compileSlack(blocksUi: unknown) {
		const workflow = {
			name: 'Slack workflow',
			nodes: [
				{
					id: 'slack-1',
					name: 'Post Lunch Train',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.3,
					position: [0, 0] as [number, number],
					parameters: { resource: 'message', operation: 'post', messageType: 'block', blocksUi },
				},
			],
			connections: {},
		};

		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/slack.workflow.json',
			JSON.stringify(workflow),
		);
		if (!result.success) throw new Error('expected compile success');
		return result.warnings;
	}

	it('surfaces a warning for a bare Block Kit array', async () => {
		const warnings = await compileSlack(
			JSON.stringify([{ type: 'section', text: { type: 'mrkdwn', text: 'Departs 12:30' } }]),
		);

		expect(warnings).toEqual([
			expect.objectContaining({
				code: 'SLACK_BLOCKS_SHAPE_INVALID',
				nodeName: 'Post Lunch Train',
			}),
		]);
	});

	it('stays quiet for a wrapped Block Kit payload', async () => {
		const warnings = await compileSlack(
			JSON.stringify({
				blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Departs 12:30' } }],
			}),
		);

		expect(warnings).toEqual([]);
	});
});

/**
 * The sandbox validates with the published SDK. These tests stand in for an
 * older published SDK: the sandbox reports no warnings, and the host must add
 * findings from the validators in the monorepo SDK.
 */
describe('compileWorkflowSource > host SDK validators', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(validateWorkflow).mockReturnValue({ valid: true, errors: [], warnings: [] });
	});

	function authorFetchNodes(names: string[], output: IDataObject[]) {
		let chain = workflowBuilder('wf-1', 'Mocks').add(
			trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } }),
		);
		for (const name of names) {
			chain = chain.to(
				node({
					type: 'n8n-nodes-base.httpRequest',
					version: 4.3,
					config: { name, parameters: { url: 'https://example.com' }, output },
				}),
			);
		}
		return chain;
	}

	async function compileInSandbox(
		authored: ReturnType<typeof authorFetchNodes>,
		sandboxWarnings: unknown[] = [],
	) {
		vi.mocked(runInSandbox).mockResolvedValueOnce({
			exitCode: 0,
			stdout: JSON.stringify({
				success: true,
				workflow: authored.toJSON({ tidyUp: true }),
				declaredOutputFixtures: authored.generatePinData().toJSON().pinData,
				warnings: sandboxWarnings,
			}),
			stderr: '',
		});
		const result = await compileWorkflowSource(makeContext(), 'src/workflows/main.workflow.ts', '');
		if (!result.success) throw new Error('expected compile success');
		return result.warnings.filter((w) => w.code === 'MOCK_OUTPUT_JSON_ENVELOPE');
	}

	it('reports a wrapped mock output that the sandbox SDK did not report', async () => {
		const warnings = await compileInSandbox(
			authorFetchNodes(['Fetch Orders'], [{ json: { orderId: 'ord_1' } }]),
		);

		expect(warnings).toEqual([
			expect.objectContaining({
				code: 'MOCK_OUTPUT_JSON_ENVELOPE',
				nodeName: 'Fetch Orders',
				severity: 'warning',
			}),
		]);
	});

	it('does not repeat a finding that the sandbox SDK already reported', async () => {
		const authored = authorFetchNodes(['Fetch Orders'], [{ json: { orderId: 'ord_1' } }]);
		const sandbox = authored.validate();

		const warnings = await compileInSandbox(authored, [...sandbox.errors, ...sandbox.warnings]);

		expect(warnings).toHaveLength(1);
	});

	it('caps host-only findings to keep the build result small', async () => {
		const names = Array.from({ length: 8 }, (_, index) => `Fetch ${index + 1}`);

		const warnings = await compileInSandbox(
			authorFetchNodes(names, [{ json: { orderId: 'ord_1' } }]),
		);

		expect(warnings).toHaveLength(5);
	});

	it('reports nothing extra for raw mock items', async () => {
		const warnings = await compileInSandbox(
			authorFetchNodes(['Fetch Orders'], [{ orderId: 'ord_1' }]),
		);

		expect(warnings).toEqual([]);
	});
});

describe('compileWorkflowSource > target engine', () => {
	const errorOutputWorkflow = (settings?: WorkflowJSON['settings']): WorkflowJSON => ({
		name: 'Error output workflow',
		nodes: [
			{
				id: 'start',
				name: 'Start',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				id: 'fetch',
				name: 'Fetch',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
				position: [200, 0],
				parameters: { url: 'https://example.test' },
				onError: 'continueErrorOutput',
			},
		],
		connections: { Start: { main: [[{ node: 'Fetch', type: 'main', index: 0 }]] } },
		...(settings ? { settings } : {}),
	});

	const compile = async (workflow: WorkflowJSON, engine?: 'v1' | 'v2') => {
		const sdk = await vi.importActual<typeof import('@n8n/workflow-sdk')>('@n8n/workflow-sdk');
		vi.mocked(validateWorkflow).mockImplementationOnce(sdk.validateWorkflow);
		const result = await compileWorkflowSource(
			makeContext(),
			'src/workflows/error-output.workflow.json',
			JSON.stringify(workflow),
			undefined,
			engine ? { engine } : undefined,
		);
		if (!result.success) throw new Error('Expected the compile to succeed');
		return partitionWarnings(result.warnings).blocking.map((warning) => warning.code);
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('blocks a v2 build with a feature that engine v2 cannot run', async () => {
		expect(await compile(errorOutputWorkflow(), 'v2')).toContain('ENGINE_V2_CONTINUE_ERROR_OUTPUT');
	});

	it('does not check engine v2 support when the engine is v1', async () => {
		expect(await compile(errorOutputWorkflow(), 'v1')).not.toContain(
			'ENGINE_V2_CONTINUE_ERROR_OUTPUT',
		);
	});

	it('does not check engine v2 support when no engine is given', async () => {
		expect(await compile(errorOutputWorkflow())).not.toContain('ENGINE_V2_CONTINUE_ERROR_OUTPUT');
	});

	it('lets a v2 build use Retry On Fail, which engine v2 runs', async () => {
		const workflow = errorOutputWorkflow();
		workflow.nodes = workflow.nodes.map((node) =>
			node.name === 'Fetch' ? { ...node, onError: undefined, retryOnFail: true } : node,
		);

		expect(await compile(workflow, 'v2')).toEqual([]);
	});

	it('lets the engineType of the code win over the given engine', async () => {
		expect(await compile(errorOutputWorkflow({ engineType: 'v1' }), 'v2')).not.toContain(
			'ENGINE_V2_CONTINUE_ERROR_OUTPUT',
		);
	});
});
