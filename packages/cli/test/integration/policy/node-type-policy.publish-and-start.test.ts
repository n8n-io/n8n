/**
 * Pins the two points a real node type policy must reach with no grandfathering: publishing
 * and starting a run.
 *
 * Both use a workflow stored before the policy existed, which saves fine. That pairing is the
 * behaviour the RFC asks for and the one users will call a bug — "my old workflow saves but
 * will not run" — so it is worth pinning on the real paths rather than in the check's own tests.
 */
import {
	createWorkflow,
	createWorkflowWithHistory,
	getPersonalProject,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import { LICENSE_FEATURES } from '@n8n/constants';
import { ExecutionRepository, WorkflowRepository, type IWorkflowDb, type User } from '@n8n/db';
import { PolicyCheckMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings, UnrecognizedNodeTypeError, type DirectoryLoader } from 'n8n-core';
import {
	CODE_NODE_TYPE,
	CODE_TOOL_LANGCHAIN_NODE_TYPE,
	createRunExecutionData,
	NodeConnectionTypes,
	type INode,
	type INodeType,
} from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { WorkflowRunner } from '@/workflow-runner';

import { createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';
import { reloadPolicySnapshot } from './shared/policy-snapshot';

const CHECK_ID = 'node-type-availability';

const MANUAL_TRIGGER = 'n8n-nodes-base.manualTrigger';
const SCHEDULE_TRIGGER = 'n8n-nodes-base.scheduleTrigger';
const SET = 'n8n-nodes-base.set';

const testServer = utils.setupTestServer({
	endpointGroups: ['workflows', 'activeWorkflows', 'type-availability-policies'],
	modules: ['policy-infrastructure', 'type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

let owner: User;
let ownerAgent: SuperAgentTest;
let activeWorkflowManager: ActiveWorkflowManager;
let workflowRepository: WorkflowRepository;
let executionRepository: ExecutionRepository;

const workflowsConfig = Container.get(WorkflowsConfig);
const originalUsePublicationService = workflowsConfig.useWorkflowPublicationService;

const node = (type: string, name = type): INode => ({
	id: uuid(),
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

/** The `set` node stays unconnected: the check reads the node list, not the graph. */
const withBlockedNode = (triggerType: string) => [node(triggerType), node(SET)];

/** The blocked type is only a node tool of the inline agent, never a workflow node. */
const withBlockedInlineAgentTool = (triggerType: string): INode[] => [
	node(triggerType),
	{
		...node('n8n-nodes-base.messageAnAgent', 'Message an Agent'),
		parameters: {
			agentSource: 'inline',
			inlineAgent: {
				config: {
					tools: [
						{
							type: 'node',
							name: 'Set fields',
							node: { nodeType: SET, nodeTypeVersion: 1, nodeParameters: {} },
						},
					],
				},
			},
		},
	},
];

async function denyAtInstanceScope(ruleId: string, type: string) {
	const response = await ownerAgent.put('/node-type-policies/instance').send({
		rules: [{ id: ruleId, action: 'deny', selector: { kind: 'name', value: type } }],
		defaultAction: 'allow',
		version: 0,
	});

	expect(response.statusCode).toBe(200);
}

const denySetAtInstanceScope = async () => await denyAtInstanceScope('deny-set', SET);

/** Code Tool has no rule of its own: the rule on Code, the node it follows, decides it. */
const denyCodeAtInstanceScope = async () => await denyAtInstanceScope('deny-code', CODE_NODE_TYPE);

const violationFor = (subject: string, matchedRuleId: string) => ({
	kind: 'node-type-unavailable',
	checkId: CHECK_ID,
	message: `Node type "${subject}" is blocked by an instance policy`,
	subject,
	subjectType: 'nodeType',
	scope: 'instance',
	matchedRuleId,
	optInAvailable: false,
});

const expectedViolation = violationFor(SET, 'deny-set');
const codeToolViolation = violationFor(CODE_TOOL_LANGCHAIN_NODE_TYPE, 'deny-code');

const LANGCHAIN_PACKAGE = '@n8n/n8n-nodes-langchain';

/**
 * Loads a stand-in for the Code Tool node. The test node set holds `n8n-nodes-base` nodes only,
 * and publish and run must know every node type before the policy check runs.
 */
function loadCodeToolNode() {
	const codeTool: INodeType = {
		description: {
			displayName: 'Code Tool',
			name: 'toolCode',
			group: ['transform'],
			version: 1,
			description: '',
			defaults: {},
			inputs: [],
			outputs: [NodeConnectionTypes.AiTool],
			properties: [],
		},
	};
	const loader = {
		known: { nodes: {}, credentials: {} },
		getNode: (nodeType: string) => {
			if (nodeType !== codeTool.description.name) {
				throw new UnrecognizedNodeTypeError(LANGCHAIN_PACKAGE, nodeType);
			}
			return { type: codeTool, sourcePath: '' };
		},
	} as unknown as DirectoryLoader;
	Container.get(LoadNodesAndCredentials).loaders[LANGCHAIN_PACKAGE] = loader;
}

/** The Code Tool node stays unconnected: the check reads the node list, not the graph. */
const withCodeToolNode = (triggerType: string) => [
	node(triggerType),
	node(CODE_TOOL_LANGCHAIN_NODE_TYPE, 'Code Tool'),
];

beforeAll(async () => {
	// Asserted by id, not by importing the class: the import would register the check itself,
	// and every allowed case below would pass with the module no longer registering it.
	const registeredIds = Container.get(PolicyCheckMetadata)
		.getClasses()
		.map((checkClass) => Container.get(checkClass).id);
	expect(registeredIds).toContain(CHECK_ID);

	// The default set: a real Schedule Trigger that activation can register (its `trigger` is
	// stubbed, so it never fires) and a real Manual Trigger that a run can execute.
	await utils.initNodeTypes();
	loadCodeToolNode();
	await utils.initBinaryDataService();

	owner = await createOwner();
	ownerAgent = testServer.authAgentFor(owner);

	Container.get(InstanceSettings).markAsLeader();
	activeWorkflowManager = Container.get(ActiveWorkflowManager);
	workflowRepository = Container.get(WorkflowRepository);
	executionRepository = Container.get(ExecutionRepository);

	// Activation is asserted through `ActiveWorkflowManager`; the publication applier enforces
	// the same point in its own tests.
	workflowsConfig.useWorkflowPublicationService = false;
});

afterAll(() => {
	workflowsConfig.useWorkflowPublicationService = originalUsePublicationService;
});

afterEach(async () => {
	await activeWorkflowManager.removeAll();
	await activeWorkflowManager.clearAllActivationErrors();

	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
		'ExecutionEntity',
		'WorkflowEntity',
		'SharedWorkflow',
		'WebhookEntity',
		'WorkflowHistory',
		'WorkflowPublishHistory',
	]);
	await reloadPolicySnapshot();
});

describe('POST /workflows/:workflowId/activate', () => {
	test('refuses to publish a stored workflow that carries a blocked type', async () => {
		const workflow = await createWorkflowWithHistory(
			{ name: 'Publishing', nodes: withBlockedNode(SCHEDULE_TRIGGER), connections: {} },
			owner,
		);
		await denySetAtInstanceScope();

		const response = await ownerAgent
			.post(`/workflows/${workflow.id}/activate`)
			.send({ versionId: workflow.versionId })
			.expect(403);

		expect(response.body).toMatchObject({
			code: 403,
			meta: { violations: [expectedViolation] },
		});

		const stored = await workflowRepository.findOneBy({ id: workflow.id });
		expect(stored?.activeVersionId).toBeNull();
		expect(activeWorkflowManager.allActiveInMemory()).not.toContain(workflow.id);
	});

	test('refuses to publish a workflow whose inline agent has a blocked node tool', async () => {
		const workflow = await createWorkflowWithHistory(
			{
				name: 'Publishing',
				nodes: withBlockedInlineAgentTool(SCHEDULE_TRIGGER),
				connections: {},
			},
			owner,
		);
		await denySetAtInstanceScope();

		const response = await ownerAgent
			.post(`/workflows/${workflow.id}/activate`)
			.send({ versionId: workflow.versionId })
			.expect(403);

		expect(response.body).toMatchObject({ meta: { violations: [expectedViolation] } });
		const stored = await workflowRepository.findOneBy({ id: workflow.id });
		expect(stored?.activeVersionId).toBeNull();
	});

	test('refuses to publish a stored workflow with a tool node whose base node is blocked', async () => {
		const workflow = await createWorkflowWithHistory(
			{ name: 'Publishing', nodes: withCodeToolNode(SCHEDULE_TRIGGER), connections: {} },
			owner,
		);
		await denyCodeAtInstanceScope();

		const response = await ownerAgent
			.post(`/workflows/${workflow.id}/activate`)
			.send({ versionId: workflow.versionId })
			.expect(403);

		expect(response.body).toMatchObject({ meta: { violations: [codeToolViolation] } });
		const stored = await workflowRepository.findOneBy({ id: workflow.id });
		expect(stored?.activeVersionId).toBeNull();
	});

	test('publishes as usual when no rule matches the workflow', async () => {
		const workflow = await createWorkflowWithHistory(
			{ name: 'Publishing', nodes: [node(SCHEDULE_TRIGGER)], connections: {} },
			owner,
		);
		await denySetAtInstanceScope();

		await ownerAgent
			.post(`/workflows/${workflow.id}/activate`)
			.send({ versionId: workflow.versionId })
			.expect(200);

		const stored = await workflowRepository.findOneBy({ id: workflow.id });
		expect(stored?.activeVersionId).toBe(workflow.versionId);
	});
});

describe('starting a run', () => {
	const run = async (workflow: IWorkflowDb) =>
		await Container.get(WorkflowRunner).run(
			{
				workflowData: workflow,
				executionMode: 'trigger',
				executionData: createRunExecutionData({}),
			},
			true,
		);

	async function waitForFinalStatus(executionId: string, timeout = 20000) {
		const start = Date.now();

		while (Date.now() - start < timeout) {
			const execution = await executionRepository.findOne({ where: { id: executionId } });
			if (execution && ['error', 'success', 'crashed'].includes(execution.status)) {
				return execution;
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}

		throw new Error(`Execution ${executionId} did not finish within ${timeout}ms`);
	}

	test('fails the run with the structured violation', async () => {
		const workflow = await createWorkflow(
			{ name: 'Running', nodes: withBlockedNode(MANUAL_TRIGGER), connections: {} },
			owner,
		);
		await denySetAtInstanceScope();

		const executionId = await run(workflow);

		const execution = await waitForFinalStatus(executionId);
		expect(execution.status).toBe('error');

		const stored = await executionRepository.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});
		const error = stored?.data.resultData.error as unknown as {
			message: string;
			violations?: unknown[];
		};

		const { id: projectId } = await getPersonalProject(owner);
		expect(error?.violations).toEqual([{ ...expectedViolation, projectId }]);
	});

	test('fails the run of a workflow whose inline agent has a blocked node tool', async () => {
		const workflow = await createWorkflow(
			{ name: 'Running', nodes: withBlockedInlineAgentTool(MANUAL_TRIGGER), connections: {} },
			owner,
		);
		await denySetAtInstanceScope();

		const executionId = await run(workflow);

		const execution = await waitForFinalStatus(executionId);
		expect(execution.status).toBe('error');
		const stored = await executionRepository.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});
		const error = stored?.data.resultData.error as unknown as { violations?: unknown[] };
		const { id: projectId } = await getPersonalProject(owner);
		expect(error?.violations).toEqual([{ ...expectedViolation, projectId }]);
	});

	test('fails the run of a workflow with a tool node whose base node is blocked', async () => {
		const workflow = await createWorkflow(
			{ name: 'Running', nodes: withCodeToolNode(MANUAL_TRIGGER), connections: {} },
			owner,
		);
		await denyCodeAtInstanceScope();

		const executionId = await run(workflow);

		const execution = await waitForFinalStatus(executionId);
		expect(execution.status).toBe('error');
		const stored = await executionRepository.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});
		const error = stored?.data.resultData.error as unknown as { violations?: unknown[] };
		const { id: projectId } = await getPersonalProject(owner);
		expect(error?.violations).toEqual([{ ...codeToolViolation, projectId }]);
	});

	test('runs as usual when no rule matches the workflow', async () => {
		const workflow = await createWorkflow(
			{ name: 'Running', nodes: [node(MANUAL_TRIGGER)], connections: {} },
			owner,
		);
		await denySetAtInstanceScope();

		const executionId = await run(workflow);

		const execution = await waitForFinalStatus(executionId);
		expect(execution.status).toBe('success');
	});
});
