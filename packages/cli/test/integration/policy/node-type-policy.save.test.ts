/**
 * Pins what a real node type policy decides at `workflowSave` and `workflowTransfer`, through
 * the REST routes and the real decision pipeline.
 *
 * The check's unit tests mock the policy store, so they prove the diff logic but not that a
 * policy written through the API reaches a save at all. Grandfathering is the reason this has
 * to be an integration test: it depends on the stored workflow the host loads, which no unit
 * test supplies for real.
 */
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import { WorkflowRepository, type Project, type User } from '@n8n/db';
import { PolicyCheckMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE, type INode } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { ActiveWorkflowManager } from '@/active-workflow-manager';

import { createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';
import { reloadPolicySnapshot } from './shared/policy-snapshot';

const CHECK_ID = 'node-type-availability';

const MANUAL_TRIGGER = 'n8n-nodes-base.manualTrigger';
const SET = 'n8n-nodes-base.set';
const GMAIL = 'n8n-nodes-base.gmail';
const GMAIL_TOOL = 'n8n-nodes-base.gmailTool';
const SCHEDULE_TRIGGER = 'n8n-nodes-base.scheduleTrigger';
const DATE_TIME = 'n8n-nodes-base.dateTime';

// `endpointGroups` is load-bearing beyond the routes it mounts: `setupTestServer` only reaches
// `ModuleRegistry.initModules` when it is set, and that init is what registers both the
// enforcement implementation and this feature's check.
const testServer = utils.setupTestServer({
	endpointGroups: ['workflows', 'type-availability-policies'],
	modules: ['policy-infrastructure', 'type-availability-policies'],
	enabledFeatures: [
		LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES,
		LICENSE_FEATURES.SHARING,
		LICENSE_FEATURES.ADVANCED_PERMISSIONS,
	],
});

mockInstance(ActiveWorkflowManager);

let owner: User;
let projectAdmin: User;
let ownerAgent: SuperAgentTest;
let adminAgent: SuperAgentTest;
let project: Project;
let otherProject: Project;
let workflowRepository: WorkflowRepository;

const node = (type: string, name = type): INode => ({
	id: uuid(),
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

const rule = (id: string, action: 'allow' | 'deny' | 'delegate', value: string) => ({
	id,
	action,
	selector: { kind: 'name', value },
});

type PolicyWrite = { rules: ReturnType<typeof rule>[]; defaultAction?: string; version?: number };

async function putInstancePolicy({ rules, defaultAction = 'allow', version = 0 }: PolicyWrite) {
	const response = await ownerAgent
		.put('/node-type-policies/instance')
		.send({ rules, defaultAction, version });

	expect(response.statusCode).toBe(200);

	return response.body as { version: number };
}

async function putProjectPolicy(
	projectId: string,
	{ rules, defaultAction = 'allow', version = 0 }: PolicyWrite,
) {
	const response = await adminAgent
		.put(`/projects/${projectId}/node-type-policies/project`)
		.send({ rules, defaultAction, version });

	expect(response.statusCode).toBe(200);

	return response.body as { version: number };
}

const violationFor = (
	typeName: string,
	scope: 'instance' | 'project',
	matchedRuleId: string,
	{ projectId, optInAvailable = false }: { projectId?: string; optInAvailable?: boolean } = {},
) => ({
	kind: 'node-type-unavailable',
	checkId: CHECK_ID,
	message: `Node type "${typeName}" is blocked by ${scope === 'instance' ? 'an instance policy' : 'a project policy'}`,
	subject: typeName,
	subjectType: 'nodeType',
	scope,
	matchedRuleId,
	...(projectId !== undefined && { projectId }),
	optInAvailable,
});

beforeAll(async () => {
	/**
	 * Asserted by id rather than by importing the class: importing it would run
	 * `@PolicyCheck()` here, and every case below would then pass even if the module stopped
	 * registering it — the silent allow-all this suite exists to catch.
	 */
	const registeredIds = Container.get(PolicyCheckMetadata)
		.getClasses()
		.map((checkClass) => Container.get(checkClass).id);
	expect(registeredIds).toContain(CHECK_ID);

	await utils.initNodeTypes();
	workflowRepository = Container.get(WorkflowRepository);

	owner = await createOwner();
	projectAdmin = await createMember();
	ownerAgent = testServer.authAgentFor(owner);
	adminAgent = testServer.authAgentFor(projectAdmin);

	project = await createTeamProject('Policy project', projectAdmin);
	otherProject = await createTeamProject('Other project', projectAdmin);
});

afterEach(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
		'WorkflowEntity',
		'SharedWorkflow',
		'WorkflowHistory',
		'WorkflowPublishHistory',
	]);
	await reloadPolicySnapshot();
});

describe('PATCH /workflows/:workflowId', () => {
	/** Stored before the policy exists, the way real content predates a new restriction. */
	const storeWorkflowWith = async (nodes: INode[]) =>
		await createWorkflow({ name: 'Stored workflow', nodes, connections: {} }, owner);

	test('saves a stored workflow whose blocked type it already had', async () => {
		const workflow = await storeWorkflowWith([node(MANUAL_TRIGGER), node(SET)]);
		await putInstancePolicy({ rules: [rule('deny-set', 'deny', SET)] });

		await ownerAgent
			.patch(`/workflows/${workflow.id}`)
			.send({
				name: 'Renamed',
				nodes: [node(MANUAL_TRIGGER), node(SET)],
				connections: {},
			})
			.expect(200);

		const stored = await workflowRepository.findOneBy({ id: workflow.id });
		expect(stored?.name).toBe('Renamed');
	});

	test('reports only the newly added blocked type', async () => {
		const workflow = await storeWorkflowWith([node(MANUAL_TRIGGER), node(SET)]);
		await putInstancePolicy({
			rules: [rule('deny-set', 'deny', SET), rule('deny-schedule', 'deny', SCHEDULE_TRIGGER)],
		});

		const response = await ownerAgent
			.patch(`/workflows/${workflow.id}`)
			.send({
				name: 'Renamed',
				nodes: [node(MANUAL_TRIGGER), node(SET), node(SCHEDULE_TRIGGER)],
				connections: {},
			})
			.expect(403);

		expect(response.body).toMatchObject({
			code: 403,
			meta: { violations: [violationFor(SCHEDULE_TRIGGER, 'instance', 'deny-schedule')] },
		});
	});

	test('leaves the stored workflow untouched when the save is blocked', async () => {
		const workflow = await storeWorkflowWith([node(MANUAL_TRIGGER)]);
		await putInstancePolicy({ rules: [rule('deny-set', 'deny', SET)] });

		await ownerAgent
			.patch(`/workflows/${workflow.id}`)
			.send({ name: 'Renamed', nodes: [node(MANUAL_TRIGGER), node(SET)], connections: {} })
			.expect(403);

		const stored = await workflowRepository.findOneBy({ id: workflow.id });
		expect(stored?.name).toBe('Stored workflow');
		expect(stored?.nodes.map((storedNode) => storedNode.type)).toEqual([MANUAL_TRIGGER]);
	});

	test('saves as usual when no rule matches', async () => {
		const workflow = await storeWorkflowWith([node(MANUAL_TRIGGER)]);
		await putInstancePolicy({ rules: [rule('deny-schedule', 'deny', SCHEDULE_TRIGGER)] });

		await ownerAgent
			.patch(`/workflows/${workflow.id}`)
			.send({ name: 'Renamed', nodes: [node(MANUAL_TRIGGER), node(SET)], connections: {} })
			.expect(200);
	});
});

describe('inline agents', () => {
	const inlineAgentNode = (): INode => ({
		...node('n8n-nodes-base.messageAnAgent', 'Message an Agent'),
		parameters: {
			agentSource: 'inline',
			inlineAgent: {
				config: {
					tools: [
						{
							type: 'node',
							name: 'Current date',
							node: { nodeType: DATE_TIME, nodeTypeVersion: 2, nodeParameters: {} },
						},
					],
				},
			},
		},
	});

	test('blocks a create whose inline agent has a blocked node tool', async () => {
		await putInstancePolicy({ rules: [rule('deny-date-time', 'deny', DATE_TIME)] });

		const response = await ownerAgent
			.post('/workflows')
			.send({
				name: 'New workflow',
				nodes: [node(MANUAL_TRIGGER), inlineAgentNode()],
				connections: {},
			})
			.expect(403);

		expect(response.body).toMatchObject({
			code: 403,
			meta: { violations: [violationFor(DATE_TIME, 'instance', 'deny-date-time')] },
		});
		await expect(workflowRepository.count()).resolves.toBe(0);
	});

	test('grandfathers an inline agent tool the stored workflow already had', async () => {
		const workflow = await createWorkflow(
			{
				name: 'Stored workflow',
				nodes: [node(MANUAL_TRIGGER), inlineAgentNode()],
				connections: {},
			},
			owner,
		);
		await putInstancePolicy({ rules: [rule('deny-date-time', 'deny', DATE_TIME)] });

		await ownerAgent
			.patch(`/workflows/${workflow.id}`)
			.send({ name: 'Renamed', nodes: [node(MANUAL_TRIGGER), inlineAgentNode()], connections: {} })
			.expect(200);
	});
});

describe('POST /workflows', () => {
	test('blocks a create that carries a blocked type and writes nothing', async () => {
		await putInstancePolicy({ rules: [rule('deny-set', 'deny', SET)] });

		const response = await ownerAgent
			.post('/workflows')
			.send({
				name: 'New workflow',
				nodes: [node(MANUAL_TRIGGER), node(SET)],
				connections: {},
			})
			.expect(403);

		expect(response.body).toMatchObject({
			code: 403,
			meta: { violations: [violationFor(SET, 'instance', 'deny-set')] },
		});
		await expect(workflowRepository.count()).resolves.toBe(0);
	});

	test('blocks the synthetic tool variant of a blocked type', async () => {
		await putInstancePolicy({ rules: [rule('deny-gmail', 'deny', GMAIL)] });

		const response = await ownerAgent
			.post('/workflows')
			.send({
				name: 'New workflow',
				nodes: [node(MANUAL_TRIGGER), node(GMAIL_TOOL)],
				connections: {},
			})
			.expect(403);

		expect(response.body).toMatchObject({
			code: 403,
			meta: { violations: [violationFor(GMAIL_TOOL, 'instance', 'deny-gmail')] },
		});
	});

	test('blocks the real tool node that does the same job as a blocked type', async () => {
		await putInstancePolicy({ rules: [rule('deny-code', 'deny', CODE_NODE_TYPE)] });

		const response = await ownerAgent
			.post('/workflows')
			.send({
				name: 'New workflow',
				nodes: [node(MANUAL_TRIGGER), node(CODE_TOOL_LANGCHAIN_NODE_TYPE)],
				connections: {},
			})
			.expect(403);

		expect(response.body).toMatchObject({
			code: 403,
			meta: {
				violations: [violationFor(CODE_TOOL_LANGCHAIN_NODE_TYPE, 'instance', 'deny-code')],
			},
		});
	});

	test('has nothing to grandfather, so a create is judged on its whole content', async () => {
		await putInstancePolicy({
			rules: [rule('deny-set', 'deny', SET), rule('deny-schedule', 'deny', SCHEDULE_TRIGGER)],
		});

		const response = await ownerAgent
			.post('/workflows')
			.send({
				name: 'New workflow',
				nodes: [node(SET), node(SCHEDULE_TRIGGER)],
				connections: {},
			})
			.expect(403);

		const { id: projectId } = await getPersonalProject(owner);
		expect(response.body.meta.violations).toEqual([
			violationFor(SET, 'instance', 'deny-set', { projectId }),
			violationFor(SCHEDULE_TRIGGER, 'instance', 'deny-schedule', { projectId }),
		]);
	});
});

describe('moving a workflow to another project', () => {
	const movingWorkflow = async () =>
		await createWorkflow(
			{ name: 'Moving workflow', nodes: [node(MANUAL_TRIGGER), node(SET)], connections: {} },
			otherProject,
		);

	test('previews the workflow against the target project, with no grandfathering', async () => {
		const workflow = await movingWorkflow();
		await putProjectPolicy(project.id, { rules: [rule('deny-set', 'deny', SET)] });

		const response = await adminAgent
			.get(`/workflows/${workflow.id}/transfer-preview`)
			.query({ destinationProjectId: project.id })
			.expect(200);

		expect(response.body.data.restricted).toEqual([
			violationFor(SET, 'project', 'deny-set', { projectId: project.id }),
		]);
	});

	test('previews nothing when only the source project restricts the type', async () => {
		const workflow = await movingWorkflow();
		await putProjectPolicy(otherProject.id, { rules: [rule('deny-set', 'deny', SET)] });

		const response = await adminAgent
			.get(`/workflows/${workflow.id}/transfer-preview`)
			.query({ destinationProjectId: project.id })
			.expect(200);

		expect(response.body.data.restricted).toEqual([]);
	});

	test('moves the workflow although the target project restricts the type', async () => {
		const workflow = await movingWorkflow();
		await putProjectPolicy(project.id, { rules: [rule('deny-set', 'deny', SET)] });

		await adminAgent
			.put(`/workflows/${workflow.id}/transfer`)
			.send({ destinationProjectId: project.id })
			.expect(200);
	});
});

/**
 * The composition law reaching a save, not just the evaluator: an instance `delegate` is
 * satisfied only by an explicit project `allow`, so the same workflow flips on the project's
 * rule alone.
 */
describe('instance and project scope composition', () => {
	const saveWithSet = () =>
		adminAgent.post('/workflows').send({
			name: 'Composed',
			nodes: [node(MANUAL_TRIGGER), node(SET)],
			connections: {},
			projectId: project.id,
		});

	test('lets an explicit project allow satisfy an instance delegate', async () => {
		await putInstancePolicy({ rules: [rule('delegate-set', 'delegate', SET)] });
		await putProjectPolicy(project.id, { rules: [rule('allow-set', 'allow', SET)] });

		await saveWithSet().expect(200);
	});

	test('denies an unsatisfied instance delegate, naming the instance scope', async () => {
		await putInstancePolicy({ rules: [rule('delegate-set', 'delegate', SET)] });

		const response = await saveWithSet().expect(403);

		expect(response.body.meta.violations).toEqual([
			violationFor(SET, 'instance', 'delegate-set', {
				projectId: project.id,
				optInAvailable: true,
			}),
		]);
	});

	test('keeps an instance deny in force over a project allow', async () => {
		await putInstancePolicy({ rules: [rule('deny-set', 'deny', SET)] });
		await putProjectPolicy(project.id, { rules: [rule('allow-set', 'allow', SET)] });

		const response = await saveWithSet().expect(403);

		expect(response.body.meta.violations).toEqual([
			violationFor(SET, 'instance', 'deny-set', { projectId: project.id }),
		]);
	});
});
