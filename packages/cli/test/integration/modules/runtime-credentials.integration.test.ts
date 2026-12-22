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
 */

import { ModuleRegistry } from '@n8n/backend-common';
import { createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { Publisher } from '@n8n/backend-services';
import { ExecutionsConfig, GlobalConfig } from '@n8n/config';
import { ExecutionRepository, type IWorkflowDb, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { Cipher, ExecutionContextHookRegistry } from 'n8n-core';
import type {
	IExecuteData,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeData,
	IRunExecutionData,
	ITriggerFunctions,
	ITriggerResponse,
} from 'n8n-workflow';
import { createRunExecutionData, NodeConnectionTypes } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { type AtExecutionStartHookContext, ExternalHooks } from '@/external-hooks';
import { JobProcessor } from '@/scaling/job-processor';
import { ScalingService } from '@/scaling/scaling.service';
import type { Job, JobData } from '@/scaling/scaling.types';
import { WorkflowRunner } from '@/workflow-runner';

import { createOwner } from '../shared/db/users';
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

const NODE_TYPES: INodeTypeData = {
	[TRIGGER_NODE_TYPE]: { type: testSensitiveTrigger, sourcePath: '' },
	[ECHO_NODE_TYPE]: { type: runtimeCredentialEcho, sourcePath: '' },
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

function buildExecutionData(triggerNode: INode): IRunExecutionData {
	const startItem: IExecuteData = {
		node: triggerNode,
		// A deep copy: stripping changes the nested objects, and each run needs the full payload.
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
	let atExecutionStart: ((context: AtExecutionStartHookContext) => Promise<void>) | undefined;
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
		await utils.initBinaryDataService();

		Container.get(ExternalHooks).registerHook('workflow.atExecutionStart', async (context) => {
			await atExecutionStart?.(context);
		});

		owner = await createOwner();
		workflowRunner = Container.get(WorkflowRunner);
		executionRepository = Container.get(ExecutionRepository);
	});

	afterEach(async () => {
		atExecutionStart = undefined;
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
	async function runWorkflow(aliases: string[]) {
		const workflowData = buildWorkflow();
		workflowData.nodes[1].parameters = { aliases: aliases.join(',') };
		const workflow = await createWorkflow(workflowData as Partial<IWorkflowDb>, owner);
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

	it('gives the value that the atExecutionStart hook sets to later nodes, and stores it', async () => {
		atExecutionStart = async (context) => {
			const callerToken = await context.getRuntimeCredential('apiKey');
			await context.setRuntimeCredential('workflow_token', `exchanged:${String(callerToken)}`);
		};

		const execution = await runWorkflow(['workflow_token']);

		expect(execution.status).toBe('success');
		const [echo] = execution.data.resultData.runData.Echo?.[0]?.data?.main?.[0] ?? [];
		expect(echo?.json.value).toBe('exchanged:secret-A');

		const secureArtifacts = execution.data.executionData?.runtimeData?.secureArtifacts;
		expect(typeof secureArtifacts).toBe('string');
		const stored = JSON.parse(await Container.get(Cipher).decryptV2(secureArtifacts as string)) as {
			artifacts: Record<string, unknown>;
		};
		expect(stored.artifacts).toMatchObject({
			apiKey: ['secret-A'],
			workflow_token: 'exchanged:secret-A',
		});
	});

	it('fails the execution before the first node when the atExecutionStart hook throws', async () => {
		atExecutionStart = async () => {
			throw new Error('The caller token is not valid');
		};

		const execution = await runWorkflow(['apiKey']);

		expect(execution.status).toBe('error');
		expect(execution.data.resultData.error?.message).toBe('The caller token is not valid');
		expect(execution.data.resultData.runData.Echo).toBeUndefined();
	});
	describe('in queue mode', () => {
		/** Jobs that main put on the queue. This test has no Redis. */
		const jobs: Job[] = [];

		beforeAll(() => {
			Container.get(GlobalConfig).executions.mode = 'queue';
			Container.get(ExecutionsConfig).mode = 'queue';
			Container.get(GlobalConfig).cache.backend = 'memory';
			Container.set(Publisher, mock<Publisher>());
			// The queue hands each job to the real worker code in this process.
			Container.set(
				ScalingService,
				mock<ScalingService>({
					setupQueue: async () => {},
					addJob: async (data: JobData) => {
						const job = mock<Job>({ id: String(jobs.length + 1), data });
						jobs.push(job);
						return job;
					},
					waitForJob: async (job: Job) => {
						await Container.get(JobProcessor).processJob(job);
					},
					popJobResult: () => undefined,
				}),
			);
		});

		afterAll(() => {
			Container.get(GlobalConfig).executions.mode = 'regular';
			Container.get(ExecutionsConfig).mode = 'regular';
		});

		it('runs the atExecutionStart hook once, on the worker, and later nodes read its value', async () => {
			const hookExecutionIds: string[] = [];
			atExecutionStart = async (context) => {
				hookExecutionIds.push(context.executionId);
				const callerToken = await context.getRuntimeCredential('apiKey');
				await context.setRuntimeCredential('workflow_token', `exchanged:${String(callerToken)}`);
			};

			const execution = await runWorkflow(['workflow_token']);

			expect(jobs.map((job) => job.data.executionId)).toEqual([execution.id]);
			// Main skips the hook when it enqueues the job; only the worker runs it.
			expect(hookExecutionIds).toEqual([execution.id]);
			expect(execution.status).toBe('success');
			const [echo] = execution.data.resultData.runData.Echo?.[0]?.data?.main?.[0] ?? [];
			expect(echo?.json.value).toBe('exchanged:secret-A');

			const secureArtifacts = execution.data.executionData?.runtimeData?.secureArtifacts;
			const stored = JSON.parse(
				await Container.get(Cipher).decryptV2(secureArtifacts as string),
			) as { artifacts: Record<string, unknown> };
			expect(stored.artifacts).toMatchObject({
				apiKey: ['secret-A'],
				workflow_token: 'exchanged:secret-A',
			});
		});
	});
});
