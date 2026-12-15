/**
 * Integration test for the runtime-credentials backend module.
 *
 * Drives a workflow with a synthetic trigger payload through `WorkflowRunner`
 * and verifies the full path: configured rule → trigger payload stripped at
 * context establishment → downstream node reads value via `getRuntimeCredential`.
 *
 * Uses two inline test nodes (registered under the `n8n-nodes-base.*` namespace
 * the integration `initNodeTypes` helper expects):
 *   - `testSensitiveTrigger` — bare trigger description; never actually fires,
 *     the test feeds its output directly via `nodeExecutionStack`.
 *   - `runtimeCredentialEcho` — calls `this.getRuntimeCredential(alias)` for a
 *     CSV list of aliases and emits one item per alias.
 *   - `runtimeCredentialSet` — calls `this.setRuntimeCredential(alias, value)`.
 *   - `runtimeCredentialRequest` — sends a request with the inline credential
 *     type `testRuntimeCredentialApi`, whose `authenticate` reads and sets
 *     runtime credentials.
 */

import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { ExecutionRepository, type IWorkflowDb, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { Cipher, ExecutionContextHookRegistry } from 'n8n-core';
import type {
	IAuthenticateContext,
	ICredentialDataDecryptedObject,
	ICredentialType,
	IExecuteData,
	IExecuteFunctions,
	IHttpRequestOptions,
	INode,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeData,
	IRunExecutionData,
	ITriggerFunctions,
	ITriggerResponse,
} from 'n8n-workflow';
import { createRunExecutionData, NodeConnectionTypes, toSecureArtifacts } from 'n8n-workflow';
import nock from 'nock';
import { v4 as uuid } from 'uuid';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { WorkflowRunner } from '@/workflow-runner';

import { saveCredential } from '../shared/db/credentials';
import { createOwner } from '../shared/db/users';
import { LicenseMocker } from '../shared/license';
import * as utils from '../shared/utils';

// ---------------------------------------------------------------------------
// Inline test nodes
// ---------------------------------------------------------------------------

const TRIGGER_NODE_TYPE = 'n8n-nodes-base.testSensitiveTrigger';
const ECHO_NODE_TYPE = 'n8n-nodes-base.runtimeCredentialEcho';

const testSensitiveTrigger: INodeType = {
	description: {
		displayName: 'Test Sensitive Trigger',
		name: 'testSensitiveTrigger',
		group: ['trigger'],
		version: 1,
		description: 'Synthetic trigger for runtime-credentials integration tests',
		defaults: { name: 'Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		properties: [],
	},
	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		// Never actually invoked — the test pre-populates the trigger output via
		// `nodeExecutionStack`. Provided only to satisfy the trigger interface.
		return {};
	},
};

const runtimeCredentialEcho: INodeType = {
	description: {
		displayName: 'Runtime Credential Echo',
		name: 'runtimeCredentialEcho',
		group: ['transform'],
		version: 1,
		description: 'Echoes the result of getRuntimeCredential for each requested alias',
		defaults: { name: 'Echo' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			{
				displayName: 'Aliases',
				name: 'aliases',
				type: 'string',
				default: '',
				description: 'Comma-separated alias list',
			},
		],
	},
	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const aliases = (this.getNodeParameter('aliases', 0) as string)
			.split(',')
			.map((a) => a.trim())
			.filter((a) => a.length > 0);

		const out: INodeExecutionData[] = await Promise.all(
			aliases.map(async (alias) => {
				const value = await this.getRuntimeCredential(alias);
				return {
					json: {
						alias,
						value: value === undefined ? null : value,
						valueType: typeof value,
					},
				};
			}),
		);

		return [out];
	},
};

const SET_NODE_TYPE = 'n8n-nodes-base.runtimeCredentialSet';
const REQUEST_NODE_TYPE = 'n8n-nodes-base.runtimeCredentialRequest';
const CREDENTIAL_TYPE = 'testRuntimeCredentialApi';
const API_URL = 'https://api.runtime-credentials.test';

const runtimeCredentialSet: INodeType = {
	description: {
		displayName: 'Runtime Credential Set',
		name: 'runtimeCredentialSet',
		group: ['transform'],
		version: 1,
		description: 'Sets a runtime credential and passes its input through',
		defaults: { name: 'Set' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			{ displayName: 'Alias', name: 'alias', type: 'string', default: '' },
			{ displayName: 'Value', name: 'value', type: 'string', default: '' },
		],
	},
	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		await this.setRuntimeCredential(
			this.getNodeParameter('alias', 0) as string,
			this.getNodeParameter('value', 0) as string,
		);
		return [this.getInputData()];
	},
};

const runtimeCredentialRequest: INodeType = {
	description: {
		displayName: 'Runtime Credential Request',
		name: 'runtimeCredentialRequest',
		group: ['transform'],
		version: 1,
		description: 'Sends one request with the test credential',
		defaults: { name: 'Request' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: CREDENTIAL_TYPE, required: true }],
		properties: [],
	},
	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const response = await this.helpers.httpRequestWithAuthentication.call(this, CREDENTIAL_TYPE, {
			url: `${API_URL}/items`,
		});
		return [[{ json: response }]];
	},
};

/**
 * Exchanges the value that the trigger rule `apiKey` stripped, keeps the result
 * under the alias `exchangedToken`, and sends it as the bearer token.
 */
class TestRuntimeCredentialApi implements ICredentialType {
	name = CREDENTIAL_TYPE;

	displayName = 'Test Runtime Credential API';

	properties: INodeProperties[] = [];

	async authenticate(
		_credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
		context?: IAuthenticateContext,
	): Promise<IHttpRequestOptions> {
		const [incoming] = (await context?.getRuntimeCredential('apiKey')) as string[];
		const exchanged = `exchanged-${incoming}`;
		await context?.setRuntimeCredential('exchangedToken', exchanged);
		requestOptions.headers = { ...requestOptions.headers, Authorization: `Bearer ${exchanged}` };
		return requestOptions;
	}
}

const NODE_TYPES: INodeTypeData = {
	[TRIGGER_NODE_TYPE]: { type: testSensitiveTrigger, sourcePath: '' },
	[ECHO_NODE_TYPE]: { type: runtimeCredentialEcho, sourcePath: '' },
	[SET_NODE_TYPE]: { type: runtimeCredentialSet, sourcePath: '' },
	[REQUEST_NODE_TYPE]: { type: runtimeCredentialRequest, sourcePath: '' },
};

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const RULES = {
	apiKey: { nodeType: '*', path: 'headers.authorization' },
	formPwd: { nodeType: TRIGGER_NODE_TYPE, path: 'body.password' },
	wrongNodeType: { nodeType: 'n8n-nodes-base.formTrigger', path: 'body.password' },
	missingPath: { nodeType: '*', path: 'does.not.exist' },
};

const TRIGGER_PAYLOAD = {
	headers: { authorization: 'secret-A', ua: 'mozilla' },
	body: { password: 'pw-B', email: 'a@b.test' },
};

const REQUESTED_ALIASES = ['apiKey', 'formPwd', 'wrongNodeType', 'missingPath', 'unknownAlias'];

function buildWorkflow() {
	const triggerId = uuid();
	const echoId = uuid();

	return {
		name: 'Runtime Credentials Integration',
		nodes: [
			{
				id: triggerId,
				name: 'Trigger',
				type: TRIGGER_NODE_TYPE,
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {},
			},
			{
				id: echoId,
				name: 'Echo',
				type: ECHO_NODE_TYPE,
				typeVersion: 1,
				position: [200, 0] as [number, number],
				parameters: { aliases: REQUESTED_ALIASES.join(',') },
			},
		],
		connections: {
			Trigger: {
				main: [[{ node: 'Echo', type: NodeConnectionTypes.Main, index: 0 }]],
			},
		},
	};
}

type Step = Pick<INode, 'name' | 'type' | 'parameters' | 'credentials'>;

/** Builds a workflow that runs the trigger and then the steps, one after the other. */
function buildChain(steps: Step[]) {
	const trigger: Step = { name: 'Trigger', type: TRIGGER_NODE_TYPE, parameters: {} };
	const nodes = [trigger, ...steps].map((step, index) => ({
		id: uuid(),
		typeVersion: 1,
		position: [index * 200, 0] as [number, number],
		...step,
	}));
	const connections = Object.fromEntries(
		nodes
			.slice(0, -1)
			.map((node, index) => [
				node.name,
				{ main: [[{ node: nodes[index + 1].name, type: NodeConnectionTypes.Main, index: 0 }]] },
			]),
	);

	return { name: 'Runtime Credentials Integration', nodes, connections };
}

function buildExecutionData(triggerNode: INode): IRunExecutionData {
	const startItem: IExecuteData = {
		node: triggerNode,
		// A deep copy, because the strip hook clears the matched fields in place.
		data: { main: [[{ json: structuredClone(TRIGGER_PAYLOAD) }]] },
		source: null,
	};
	return createRunExecutionData({
		executionData: { nodeExecutionStack: [startItem] },
	});
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('runtime-credentials module — integration', () => {
	let owner: User;
	let workflowRunner: WorkflowRunner;
	let executionRepository: ExecutionRepository;

	beforeAll(async () => {
		// Module init reads both env vars; they MUST be set before loadModules().
		process.env.N8N_ENV_FEAT_RUNTIME_CREDENTIALS = 'true';
		process.env.N8N_SECURITY_SENSITIVE_FIELD_RULES = JSON.stringify(RULES);

		await testModules.loadModules(['runtime-credentials']);
		await testDb.init();

		// `loadModules` only imports the module file (the @BackendModule decorator
		// fires); `initModules` is what runs each module's `init()` body — that's
		// where runtime-credentials wires its hook and provider. Both phases run
		// in production (see `commands/{start,worker,webhook}.ts`).
		await Container.get(ModuleRegistry).initModules('main');

		// Decorator-registered hooks are only instantiated when the registry's
		// init() runs. The hook decorator fires during the module's `init()`
		// above (via dynamic import), so this must come after `initModules`.
		await Container.get(ExecutionContextHookRegistry).init();

		await utils.initNodeTypes(NODE_TYPES);
		Container.get(LoadNodesAndCredentials).loaded.credentials = {
			[CREDENTIAL_TYPE]: { type: new TestRuntimeCredentialApi(), sourcePath: '' },
		};
		await utils.initBinaryDataService();
		// The read of a saved credential asks the license state.
		new LicenseMocker().mockLicenseState(Container.get(LicenseState));

		owner = await createOwner();
		workflowRunner = Container.get(WorkflowRunner);
		executionRepository = Container.get(ExecutionRepository);
	});

	afterEach(async () => {
		await testDb.truncate(['ExecutionEntity', 'WorkflowEntity']);
	});

	afterAll(async () => {
		await testDb.terminate();
		delete process.env.N8N_ENV_FEAT_RUNTIME_CREDENTIALS;
		delete process.env.N8N_SECURITY_SENSITIVE_FIELD_RULES;
	});

	async function waitForExecution(executionId: string, timeout = 10_000): Promise<void> {
		const start = Date.now();
		while (Date.now() - start < timeout) {
			const execution = await executionRepository.findOneBy({ id: executionId });
			if (execution?.finished || execution?.status === 'error') return;
			await new Promise((r) => setTimeout(r, 50));
		}
		throw new Error(`Execution ${executionId} did not complete within ${timeout}ms`);
	}

	async function loadExecution(executionId: string) {
		const e = await executionRepository.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});
		if (!e) throw new Error(`Execution ${executionId} not found`);
		return e;
	}

	async function runChain(steps: Step[]) {
		const workflow = await createWorkflow(buildChain(steps) as Partial<IWorkflowDb>, owner);
		const triggerNode = workflow.nodes.find((n) => n.name === 'Trigger') as INode;

		const executionId = await workflowRunner.run(
			{
				workflowData: workflow,
				userId: owner.id,
				executionMode: 'webhook',
				executionData: buildExecutionData(triggerNode),
			},
			true,
		);

		await waitForExecution(executionId);
		return await loadExecution(executionId);
	}

	/** The value that the Echo node read for each alias. */
	function echoedValues(execution: Awaited<ReturnType<typeof loadExecution>>) {
		const items = execution.data.resultData.runData.Echo?.[0]?.data?.main?.[0] ?? [];
		return Object.fromEntries(items.map((item) => [item.json.alias as string, item.json.value]));
	}

	it('lets a node set an alias that a later node reads, and keeps the value encrypted', async () => {
		const execution = await runChain([
			{ name: 'Set', type: SET_NODE_TYPE, parameters: { alias: 'manualToken', value: 'set-C' } },
			{ name: 'Echo', type: ECHO_NODE_TYPE, parameters: { aliases: 'manualToken,apiKey' } },
		]);

		expect(execution.status).toBe('success');
		expect(echoedValues(execution)).toEqual({ manualToken: 'set-C', apiKey: ['secret-A'] });

		// The saved execution holds the set value, and only in the encrypted artifacts.
		const secureArtifacts = execution.data.executionData?.runtimeData?.secureArtifacts as string;
		expect(secureArtifacts).not.toContain('set-C');
		expect(JSON.stringify(execution.data.resultData.runData.Set)).not.toContain('set-C');
		const decrypted = toSecureArtifacts(await Container.get(Cipher).decryptV2(secureArtifacts));
		expect(decrypted.artifacts).toEqual({
			apiKey: ['secret-A'],
			formPwd: ['pw-B'],
			manualToken: 'set-C',
		});
	});

	it('does not let a node replace a value that a trigger rule owns', async () => {
		const execution = await runChain([
			{ name: 'Set', type: SET_NODE_TYPE, parameters: { alias: 'apiKey', value: 'replaced' } },
			{ name: 'Echo', type: ECHO_NODE_TYPE, parameters: { aliases: 'apiKey' } },
		]);

		expect(execution.status).toBe('error');
		expect(execution.data.resultData.error?.message).toContain('is reserved for a trigger rule');
	});

	it('gives the authenticate method of a credential the runtime credentials', async () => {
		const credential = await saveCredential(
			{ name: 'Runtime API', type: CREDENTIAL_TYPE, data: {} },
			{ user: owner, role: 'credential:owner' },
		);
		const api = nock(API_URL, { reqheaders: { authorization: 'Bearer exchanged-secret-A' } })
			.get('/items')
			.reply(200, { ok: true });

		const execution = await runChain([
			{
				name: 'Request',
				type: REQUEST_NODE_TYPE,
				parameters: {},
				credentials: { [CREDENTIAL_TYPE]: { id: credential.id, name: credential.name } },
			},
			{ name: 'Echo', type: ECHO_NODE_TYPE, parameters: { aliases: 'exchangedToken' } },
		]);

		expect(execution.status).toBe('success');
		// `authenticate` read the stripped trigger value and sent the exchanged token.
		expect(api.isDone()).toBe(true);
		// A later node reads the alias that `authenticate` set.
		expect(echoedValues(execution)).toEqual({ exchangedToken: 'exchanged-secret-A' });
	});

	it('strips configured fields from the trigger output and exposes them via getRuntimeCredential', async () => {
		const workflow = await createWorkflow(buildWorkflow() as Partial<IWorkflowDb>, owner);
		const triggerNode = workflow.nodes.find((n) => n.name === 'Trigger') as INode;
		const executionData = buildExecutionData(triggerNode);

		const executionId = await workflowRunner.run(
			{
				workflowData: workflow,
				userId: owner.id,
				executionMode: 'webhook',
				executionData,
			},
			true,
		);

		await waitForExecution(executionId);
		const execution = await loadExecution(executionId);

		expect(execution.status).toBe('success');

		const runData = execution.data.resultData.runData;
		const triggerOutput = runData.Trigger?.[0]?.data?.main?.[0]?.[0]?.json;
		const echoOutputItems = runData.Echo?.[0]?.data?.main?.[0] ?? [];

		// --- echo output: one item per requested alias, indexed by alias ----
		const byAlias = Object.fromEntries(
			echoOutputItems.map((item) => [item.json.alias as string, item.json]),
		) as Record<string, { alias: string; value: unknown; valueType: string }>;

		expect(byAlias.apiKey.value).toEqual(['secret-A']); // wildcard rule + matched path
		expect(byAlias.formPwd.value).toEqual(['pw-B']); // node-type-scoped rule + matched path

		expect(byAlias.wrongNodeType.value).toBeNull(); // rule scoped to a different node type
		expect(byAlias.wrongNodeType.valueType).toBe('undefined');

		expect(byAlias.missingPath.value).toBeNull(); // configured path absent in payload
		expect(byAlias.missingPath.valueType).toBe('undefined');

		expect(byAlias.unknownAlias.value).toBeNull(); // alias not in rules
		expect(byAlias.unknownAlias.valueType).toBe('undefined');

		// --- trigger output: matched fields stripped, others preserved ------
		expect(triggerOutput).toBeDefined();
		expect((triggerOutput!.headers as Record<string, unknown>).authorization).toBeUndefined();
		expect((triggerOutput!.headers as Record<string, unknown>).ua).toBe('mozilla');
		expect((triggerOutput!.body as Record<string, unknown>).password).toBeUndefined();
		expect((triggerOutput!.body as Record<string, unknown>).email).toBe('a@b.test');

		// --- no-leak scrub: plaintext secrets are absent from the trigger's
		// persisted output (the artifact lives encrypted on runtimeData; the
		// Echo node legitimately re-surfaces values in its own output).
		const triggerRunDataJson = JSON.stringify(runData.Trigger);
		expect(triggerRunDataJson).not.toContain('secret-A');
		expect(triggerRunDataJson).not.toContain('pw-B');

		// --- secureArtifacts on runtimeData is encrypted (not plaintext) ----
		const secureArtifacts = execution.data.executionData?.runtimeData?.secureArtifacts;
		expect(typeof secureArtifacts).toBe('string');
		expect(secureArtifacts as string).not.toContain('secret-A');
		expect(secureArtifacts as string).not.toContain('pw-B');
	});
});
