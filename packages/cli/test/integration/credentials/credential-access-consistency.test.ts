import type { RedactableExecution } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import type { CredentialsEntity, Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';

import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks/credentials-permission-checker';
import { ExecutionRedactionService } from '@/modules/redaction/executions/execution-redaction.service';
import { createCredentials, shareCredentialWithProjects } from '@test-integration/db/credentials';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner, createUser } from '@test-integration/db/users';

import * as utils from '../shared/utils/';
import { credentialsEndpoints } from '@test-integration/endpoint-groups/credentials';
import { workflowsEndpoints } from '@test-integration/endpoint-groups/workflows';

/**
 * Several places ask whether a user may use a credential in a workflow: saving a
 * new workflow, the credential picker, a manual run, the publish check and the
 * redaction of the execution data. Each row runs one scenario through all of them,
 * so a change to one place that the others do not follow fails here.
 *
 * Where a place answers differently on purpose, the row says so in `divergence`.
 */
type Answers = { save: boolean; picker: boolean; run: boolean; publish: boolean; view: boolean };

const ALL: Answers = { save: true, picker: true, run: true, publish: true, view: true };
const NONE: Answers = { save: false, picker: false, run: false, publish: false, view: false };

const PICKER_ONLY_OFFERS_PROJECT_AND_OWN_PERSONAL_CREDENTIALS =
	'The picker offers the credentials of the workflow projects, the own personal ' +
	'credentials of a project member and global credentials. A run also accepts any ' +
	'credential the user can use through their own access.';

type Actor = 'owner' | 'admin' | 'member' | 'customUse' | 'customView';

interface Scenario {
	name: string;
	actor: Actor;
	/** Returns the project that holds the workflow. */
	workflowIn: (users: Users) => Promise<Project>;
	/** Returns the credential the workflow uses. */
	credential: (users: Users, workflowProject: Project) => Promise<CredentialsEntity>;
	expected: Answers;
	divergence?: string;
}

type Users = Record<Actor | 'otherMember', User>;

const testServer = utils.setupTestServer({
	endpointGroups: [workflowsEndpoints, credentialsEndpoints],
	enabledFeatures: ['feat:sharing', 'feat:advancedPermissions'],
});

const credentialIn = async (project: Project, name = 'Credential') =>
	await createCredentials({ name, type: 'actionNetworkApi', data: '' }, project);

const personalCredentialOf = async (user: User) =>
	await credentialIn(await getPersonalProject(user), `Personal credential of ${user.id}`);

const teamProjectWith = async (user: User, role: 'project:editor' | 'project:admin') => {
	const project = await createTeamProject();
	await linkUserToProject(user, project, role);
	return project;
};

// The node type is not registered on purpose. Without a type description, the run check
// inspects every credential that the node holds. With a registered type that does not list
// this credential type, the check would skip the credential and pass without a check.
const nodeUsing = (credential: CredentialsEntity): INode => ({
	id: 'action',
	name: 'Action',
	type: 'n8n-nodes-base.actionNetwork',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	credentials: { actionNetworkApi: { id: credential.id, name: credential.name } },
});

const executionOf = (workflowId: string, node: INode): RedactableExecution => ({
	id: 'execution-1',
	mode: 'manual',
	workflowId,
	data: createRunExecutionData({
		resultData: {
			runData: {
				Action: [
					{
						startTime: 1,
						executionTime: 1,
						executionIndex: 0,
						source: [],
						data: { main: [[{ json: { value: 'output' } }]] },
					},
				],
			},
		},
	}),
	workflowData: { settings: {}, nodes: [node] },
});

const SCENARIOS: Scenario[] = [
	// Personal projects
	{
		name: 'owner, own personal workflow, personal credential of a member',
		actor: 'owner',
		workflowIn: async ({ owner }) => await getPersonalProject(owner),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: ALL,
	},
	{
		name: 'admin, own personal workflow, personal credential of a member',
		actor: 'admin',
		workflowIn: async ({ admin }) => await getPersonalProject(admin),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: ALL,
	},
	{
		name: 'custom role with Use, own personal workflow, personal credential of a member',
		actor: 'customUse',
		workflowIn: async ({ customUse }) => await getPersonalProject(customUse),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: ALL,
	},
	{
		name: 'custom role with View, own personal workflow, personal credential of a member',
		actor: 'customView',
		workflowIn: async ({ customView }) => await getPersonalProject(customView),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: NONE,
	},
	{
		name: 'member, own personal workflow, personal credential of another member',
		actor: 'member',
		workflowIn: async ({ member }) => await getPersonalProject(member),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: NONE,
	},
	{
		name: 'owner, own personal workflow, credential of a team project',
		actor: 'owner',
		workflowIn: async ({ owner }) => await getPersonalProject(owner),
		credential: async () => await credentialIn(await createTeamProject()),
		expected: { ...ALL, picker: false },
		divergence:
			'In a personal project of a user who may use any credential, the picker offers ' +
			'only personal credentials, but a run accepts every credential.',
	},
	// Team projects
	{
		name: 'owner, team workflow, personal credential of a member that the project does not hold',
		actor: 'owner',
		workflowIn: async () => await createTeamProject(),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: NONE,
	},
	{
		name: 'admin, team workflow, personal credential of a member that the project does not hold',
		actor: 'admin',
		workflowIn: async () => await createTeamProject(),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: NONE,
	},
	{
		name: 'owner, team workflow, credential of the same project',
		actor: 'owner',
		workflowIn: async () => await createTeamProject(),
		credential: async (_, workflowProject) => await credentialIn(workflowProject),
		expected: ALL,
	},
	{
		name: 'admin, team workflow, personal credential of a member shared with the project',
		actor: 'admin',
		workflowIn: async () => await createTeamProject(),
		credential: async ({ otherMember }, workflowProject) => {
			const credential = await personalCredentialOf(otherMember);
			await shareCredentialWithProjects(credential, [workflowProject]);
			return credential;
		},
		expected: ALL,
	},
	{
		name: 'admin, team workflow, credential of another team project',
		actor: 'admin',
		workflowIn: async () => await createTeamProject(),
		credential: async () => await credentialIn(await createTeamProject()),
		expected: { ...ALL, picker: false },
		divergence: PICKER_ONLY_OFFERS_PROJECT_AND_OWN_PERSONAL_CREDENTIALS,
	},
	{
		name: 'member of the team project, own personal credential',
		actor: 'member',
		workflowIn: async ({ member }) => await teamProjectWith(member, 'project:editor'),
		credential: async ({ member }) => await personalCredentialOf(member),
		expected: ALL,
	},
	{
		name: 'member of the team project, credential of another team project they belong to',
		actor: 'member',
		workflowIn: async ({ member }) => await teamProjectWith(member, 'project:editor'),
		credential: async ({ member }) =>
			await credentialIn(await teamProjectWith(member, 'project:editor')),
		expected: { ...ALL, picker: false },
		divergence: PICKER_ONLY_OFFERS_PROJECT_AND_OWN_PERSONAL_CREDENTIALS,
	},
	{
		name: 'member of the team project, personal credential of another member',
		actor: 'member',
		workflowIn: async ({ member }) => await teamProjectWith(member, 'project:editor'),
		credential: async ({ otherMember }) => await personalCredentialOf(otherMember),
		expected: NONE,
	},
];

describe('Credential access is the same for save, picker, run, publish and view', () => {
	let users: Users;

	beforeAll(async () => {
		const useRole = await createCustomRoleWithScopeSlugs(
			['credential:list', 'credential:read', 'credential:use'],
			{ roleType: 'global' },
		);
		const viewRole = await createCustomRoleWithScopeSlugs(['credential:list', 'credential:read'], {
			roleType: 'global',
		});
		users = {
			owner: await createOwner(),
			admin: await createAdmin(),
			member: await createMember(),
			otherMember: await createMember(),
			customUse: await createUser({ role: useRole }),
			customView: await createUser({ role: viewRole }),
		};
	});

	afterEach(async () => {
		await testDb.truncate([
			'SharedCredentials',
			'CredentialsEntity',
			'SharedWorkflow',
			'WorkflowHistory',
			'WorkflowEntity',
		]);
	});

	const answersFor = async (scenario: Scenario): Promise<Answers> => {
		const user = users[scenario.actor];
		const workflowProject = await scenario.workflowIn(users);
		const credential = await scenario.credential(users, workflowProject);
		const node = nodeUsing(credential);
		const workflow = await createWorkflow({ name: 'Workflow', nodes: [node] }, workflowProject);
		const agent = testServer.authAgentFor(user);
		const checker = Container.get(CredentialsPermissionChecker);

		const saveResponse = await agent.post('/workflows').send({
			name: 'New workflow',
			nodes: [node],
			connections: {},
			projectId: workflowProject.id,
		});

		const pickerResponse = await agent
			.get('/credentials/for-workflow')
			.query({ workflowId: workflow.id });
		const pickerIds = (pickerResponse.body.data as Array<{ id: string }>).map((c) => c.id);

		const run = await checker.check(workflow.id, [node], user.id).then(
			() => true,
			() => false,
		);

		const publish =
			(await checker.findInaccessibleForUser(user.id, [node], workflow.id)).length === 0;

		const execution = await Container.get(ExecutionRedactionService).processExecution(
			executionOf(workflow.id, node),
			{ user },
		);

		return {
			save: saveResponse.statusCode === 200,
			picker: pickerIds.includes(credential.id),
			run,
			publish,
			view: execution.data.redactionInfo === undefined,
		};
	};

	it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
		'%s',
		async (_, scenario) => {
			expect(await answersFor(scenario)).toEqual(scenario.expected);
		},
	);
});
