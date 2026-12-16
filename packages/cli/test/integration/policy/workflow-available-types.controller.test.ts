import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	shareWorkflowWithUsers,
	testDb,
} from '@n8n/backend-test-utils';
import type { PolicyRule } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import { Container } from '@n8n/di';
import type { IWorkflowDb, Project, User } from '@n8n/db';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeTypes } from '@/node-types';
import { createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';
import { denyRule } from './shared/credential-type-policy';
import { reloadPolicySnapshot } from './shared/policy-snapshot';
import { fakeResolveBaseName } from './shared/workflow-index';

const nodeTypes = mockInstance(NodeTypes);

const testServer = utils.setupTestServer({
	endpointGroups: ['type-availability-policies'],
	modules: ['type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

const SLACK = 'n8n-nodes-base.slack';
const CODE = 'n8n-nodes-base.code';
const SLACK_API = 'slackApi';
const POSTGRES = 'postgres';

const KNOWN_NODE_TYPES = [SLACK, CODE];
const KNOWN_CREDENTIAL_TYPES = [SLACK_API, POSTGRES];

const ROUTES = [
	{ kind: 'node', path: 'available-types', policyPath: 'node-type-policies' },
	{
		kind: 'credential',
		path: 'available-credential-types',
		policyPath: 'credential-type-policies',
	},
] as const;

let owner: User;
let projectAdmin: User;
let projectEditor: User;
let sharedEditor: User;
let outsider: User;
let homeProject: Project;
let workflowId: string;

async function setProjectPolicy(policyPath: string, rules: PolicyRule[]) {
	const response = await testServer
		.authAgentFor(projectAdmin)
		.put(`/projects/${homeProject.id}/${policyPath}/project`)
		.send({ rules, defaultAction: 'allow', version: 0 });
	expect(response.statusCode).toBe(200);
}

async function setInstancePolicy(policyPath: string, rules: PolicyRule[]) {
	const response = await testServer
		.authAgentFor(owner)
		.put(`/${policyPath}/instance`)
		.send({ rules, defaultAction: 'allow', version: 0 });
	expect(response.statusCode).toBe(200);
}

beforeAll(async () => {
	owner = await createOwner();
	projectAdmin = await createMember();
	projectEditor = await createMember();
	sharedEditor = await createMember();
	outsider = await createMember();

	homeProject = await createTeamProject('Home project', projectAdmin);
	await linkUserToProject(projectEditor, homeProject, 'project:editor');

	const workflow = await createWorkflow({ name: 'Shared' } as Partial<IWorkflowDb>, homeProject);
	await shareWorkflowWithUsers(workflow, [sharedEditor]);
	workflowId = workflow.id;
});

beforeEach(() => {
	vi.spyOn(Container.get(LoadNodesAndCredentials), 'knownNodes', 'get').mockReturnValue(
		Object.fromEntries(KNOWN_NODE_TYPES.map((name) => [name, { className: name, sourcePath: '' }])),
	);
	nodeTypes.resolveBaseName.mockImplementation(fakeResolveBaseName());
	vi.spyOn(Container.get(LoadNodesAndCredentials), 'knownCredentials', 'get').mockReturnValue(
		Object.fromEntries(
			KNOWN_CREDENTIAL_TYPES.map((name) => [name, { className: name, sourcePath: '' }]),
		),
	);
});

afterEach(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
	]);
	await reloadPolicySnapshot();
});

describe.each(ROUTES)('GET /workflows/:workflowId/$path', ({ kind, path, policyPath }) => {
	const route = (id: string) => `/workflows/${id}/${path}`;
	const projectRoute = `/projects/:projectId/${path}`;
	const denied = kind === 'node' ? CODE : POSTGRES;
	const deniedByInstance = kind === 'node' ? SLACK : SLACK_API;

	test('gives a user the workflow is shared with the policy of its home project', async () => {
		await setProjectPolicy(policyPath, [denyRule('project-deny', denied)]);

		const projectResponse = await testServer
			.authAgentFor(sharedEditor)
			.get(projectRoute.replace(':projectId', homeProject.id));
		expect(projectResponse.statusCode).toBe(403);

		const response = await testServer.authAgentFor(sharedEditor).get(route(workflowId));

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toContainEqual({
			name: denied,
			available: false,
			scope: 'project',
			matchedRuleId: 'project-deny',
		});
		expect(JSON.stringify(response.body)).not.toContain(homeProject.id);
		expect(JSON.stringify(response.body)).not.toContain(homeProject.name);
	});

	test('gives a project member the same answer as the project route', async () => {
		await setInstancePolicy(policyPath, [denyRule('instance-deny', deniedByInstance)]);
		await setProjectPolicy(policyPath, [denyRule('project-deny', denied)]);

		const agent = testServer.authAgentFor(projectEditor);
		const [workflowResponse, projectResponse] = await Promise.all([
			agent.get(route(workflowId)),
			agent.get(projectRoute.replace(':projectId', homeProject.id)),
		]);

		expect(workflowResponse.statusCode).toBe(200);
		expect(workflowResponse.body.data).toEqual(projectResponse.body.data);
		expect(workflowResponse.body.data).toContainEqual(
			expect.objectContaining({ name: deniedByInstance, scope: 'instance' }),
		);
	});

	test('refuses a user without access to the workflow with 403', async () => {
		const response = await testServer.authAgentFor(outsider).get(route(workflowId));

		expect(response.statusCode).toBe(403);
	});

	test.each([
		['a project member', () => projectEditor],
		['the owner', () => owner],
	])('answers 404 to %s for a workflow that does not exist', async (_label, user) => {
		const response = await testServer.authAgentFor(user()).get(route('does-not-exist'));

		expect(response.statusCode).toBe(404);
	});

	test('refuses with 403 when the license feature is disabled', async () => {
		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
		try {
			const response = await testServer.authAgentFor(sharedEditor).get(route(workflowId));

			expect(response.statusCode).toBe(403);
		} finally {
			testServer.license.enable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
		}
	});
});
