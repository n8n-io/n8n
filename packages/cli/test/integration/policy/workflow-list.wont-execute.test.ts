import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import { DataSource, WorkflowDependency, WorkflowRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { IConnections, INode } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { RestrictedWorkflowRepository } from '@/modules/type-availability-policies/database/repositories/restricted-workflow.repository';
import { WorkflowIndexService } from '@/modules/workflow-index/workflow-index.service';

import { createCredentials } from '../shared/db/credentials';
import { createFolder } from '../shared/db/folders';
import { createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';
import { denyRule, putCredentialTypePolicy } from './shared/credential-type-policy';
import { reloadPolicySnapshot } from './shared/policy-snapshot';
import { indexDraft, indexVersion } from './shared/workflow-index';
import { executionBlockedByOfEach } from './shared/workflow-list';

const MANUAL_TRIGGER = 'n8n-nodes-base.manualTrigger';
const SLACK = 'n8n-nodes-base.slack';
const HTTP_REQUEST = 'n8n-nodes-base.httpRequest';
const SLACK_API = 'slackApi';
const GITHUB_API = 'githubApi';

const testServer = utils.setupTestServer({
	endpointGroups: ['workflows', 'type-availability-policies'],
	modules: ['policy-infrastructure', 'type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

let owner: User;
let ownerAgent: SuperAgentTest;

const node = (type: string, overrides: Partial<INode> = {}): INode => ({
	id: uuid(),
	name: type,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	...overrides,
});

const denySlack = {
	rules: [{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } }],
	defaultAction: 'allow',
	version: 0,
};

async function listWontExecute({
	causes = ['restrictedNode'],
	projectId,
	parentFolderId,
	includeFolders,
}: {
	causes?: WorkflowExecutionBlockCause[];
	projectId?: string;
	parentFolderId?: string;
	includeFolders?: boolean;
} = {}) {
	const filter = JSON.stringify({
		executionBlockedBy: causes,
		...(projectId && { projectId }),
		...(parentFolderId && { parentFolderId }),
	});
	const response = await ownerAgent
		.get('/workflows')
		.query({ filter, ...(includeFolders && { includeFolders }) })
		.expect(200);

	return {
		ids: response.body.data.map((row: { id: string }) => row.id).sort(),
		count: response.body.count,
	};
}

beforeAll(async () => {
	owner = await createOwner();
	ownerAgent = testServer.authAgentFor(owner);
});

afterEach(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
		'WorkflowDependency',
		'SharedCredentials',
		'CredentialsEntity',
		'SharedWorkflow',
		'WorkflowPublishedVersion',
		'WorkflowPublishHistory',
		'WorkflowEntity',
		'WorkflowHistory',
		'Folder',
	]);
	await reloadPolicySnapshot();
	testServer.license.enable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
});

describe('GET /workflows with the restricted node filter', () => {
	test('matches the version each workflow runs, in the page and in the count', async () => {
		const unpublishedWithSlack = await createWorkflow(
			{ nodes: [node(MANUAL_TRIGGER), node(SLACK)] },
			owner,
		);
		await createWorkflow({ nodes: [node(MANUAL_TRIGGER)] }, owner);

		const publishedWithSlack = await createActiveWorkflow({ nodes: [node(MANUAL_TRIGGER)] }, owner);
		await indexVersion(publishedWithSlack, publishedWithSlack.activeVersionId, 'nodeType', [
			MANUAL_TRIGGER,
			SLACK,
		]);

		const draftOnlySlack = await createActiveWorkflow(
			{ nodes: [node(MANUAL_TRIGGER), node(SLACK)] },
			owner,
		);
		await indexVersion(draftOnlySlack, draftOnlySlack.activeVersionId, 'nodeType', [
			MANUAL_TRIGGER,
		]);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);

		expect(await listWontExecute()).toEqual({
			ids: [unpublishedWithSlack.id, publishedWithSlack.id].sort(),
			count: 2,
		});
	});

	test("judges each workflow by its owner project's policy", async () => {
		const restrictingProject = await createTeamProject('Restricts Slack', owner);
		const otherProject = await createTeamProject('Allows Slack', owner);
		const restricted = await createWorkflow({ nodes: [node(SLACK)] }, restrictingProject);
		await createWorkflow({ nodes: [node(SLACK)] }, otherProject);

		await ownerAgent
			.put(`/projects/${restrictingProject.id}/node-type-policies/project`)
			.send(denySlack)
			.expect(200);

		expect(await listWontExecute()).toEqual({ ids: [restricted.id], count: 1 });
		expect(await listWontExecute({ projectId: otherProject.id })).toEqual({ ids: [], count: 0 });
	});

	test('applies the instance verdict with and without a project policy', async () => {
		const optsIn = await createTeamProject('Opts in to Slack', owner);
		const noPolicy = await createTeamProject('No policy', owner);
		await createWorkflow({ nodes: [node(SLACK)] }, optsIn);
		const deniedByInstance = await createWorkflow({ nodes: [node(HTTP_REQUEST)] }, optsIn);
		const delegatedWithoutOptIn = await createWorkflow({ nodes: [node(SLACK)] }, noPolicy);

		await ownerAgent
			.put('/node-type-policies/instance')
			.send({
				rules: [
					{ id: 'deny-http', action: 'deny', selector: { kind: 'name', value: HTTP_REQUEST } },
					{ id: 'delegate-slack', action: 'delegate', selector: { kind: 'name', value: SLACK } },
				],
				defaultAction: 'allow',
				version: 0,
			})
			.expect(200);
		await ownerAgent
			.put(`/projects/${optsIn.id}/node-type-policies/project`)
			.send({
				rules: [{ id: 'allow-slack', action: 'allow', selector: { kind: 'name', value: SLACK } }],
				defaultAction: 'allow',
				version: 0,
			})
			.expect(200);

		expect(await listWontExecute()).toEqual({
			ids: [deniedByInstance.id, delegatedWithoutOptIn.id].sort(),
			count: 2,
		});
	});

	test('counts a disabled node, as enforcement does', async () => {
		const disabledSlack = await createWorkflow(
			{ nodes: [node(MANUAL_TRIGGER), node(SLACK, { disabled: true })] },
			owner,
		);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);

		expect(await listWontExecute()).toEqual({ ids: [disabledSlack.id], count: 1 });
	});

	test('keeps the folders when the list includes them', async () => {
		const project = await createTeamProject('With folders', owner);
		const folder = await createFolder(project);
		const restricted = await createWorkflow({ nodes: [node(SLACK)] }, project);
		await createWorkflow({ nodes: [node(MANUAL_TRIGGER)] }, project);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);

		expect(await listWontExecute({ projectId: project.id, includeFolders: true })).toEqual({
			ids: [folder.id, restricted.id].sort(),
			count: 2,
		});
	});

	test('reaches the workflows in nested folders of the folder it lists', async () => {
		const project = await createTeamProject('Nested folders', owner);
		const folder = await createFolder(project);
		const subfolder = await createFolder(project, { parentFolder: folder });
		const otherFolder = await createFolder(project);
		const inFolder = await createWorkflow({ nodes: [node(SLACK)], parentFolder: folder }, project);
		const inSubfolder = await createWorkflow(
			{ nodes: [node(SLACK)], parentFolder: subfolder },
			project,
		);
		await createWorkflow({ nodes: [node(SLACK)], parentFolder: otherFolder }, project);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);

		expect(await listWontExecute({ projectId: project.id, parentFolderId: folder.id })).toEqual({
			ids: [inFolder.id, inSubfolder.id].sort(),
			count: 2,
		});
	});

	test('matches nothing when the license has lapsed, as enforcement stops too', async () => {
		await createWorkflow({ nodes: [node(SLACK)] }, owner);
		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);

		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		expect(await listWontExecute()).toEqual({ ids: [], count: 0 });
	});

	test('matches nothing when no policy restricts a node type in use', async () => {
		await createWorkflow({ nodes: [node(SLACK)] }, owner);

		expect(await listWontExecute()).toEqual({ ids: [], count: 0 });
	});
});

/** A workflow whose draft uses the given credential ids, as the workflow index stores them. */
async function createWorkflowUsingCredentials(
	credentialIds: string[],
	homeOwner: Parameters<typeof createWorkflow>[1],
) {
	const workflow = await createWorkflow({ nodes: [node(MANUAL_TRIGGER)] }, homeOwner);
	await indexVersion(workflow, null, 'credentialId', credentialIds);
	return workflow;
}

/** A Slack node that uses the Slack API credential with the given id. */
const slackNode = (credentialId: string, overrides: Partial<INode> = {}) =>
	node(SLACK, { credentials: { [SLACK_API]: { id: credentialId, name: 'Slack' } }, ...overrides });

/** A workflow whose draft has the given nodes, indexed by the workflow index. */
const createIndexedWorkflow = async (nodes: INode[], connections: IConnections = {}) =>
	await indexDraft(await createWorkflow({ nodes, connections }, owner));

const createCredential = async (type: string) =>
	await createCredentials({ name: type, type, data: '' });

const denySlackApi = async (projectId: string | null) =>
	await putCredentialTypePolicy(ownerAgent, projectId, {
		rules: [denyRule('deny-slack-api', SLACK_API)],
	});

describe('GET /workflows with the restricted credential filter', () => {
	const restrictedCredential = { causes: ['restrictedCredential' as const] };

	test('matches a workflow that uses a credential of a denied type, in the page and in the count', async () => {
		const slack = await createCredential(SLACK_API);
		const github = await createCredential(GITHUB_API);
		const usesSlack = await createWorkflowUsingCredentials([slack.id], owner);
		await createWorkflowUsingCredentials([github.id], owner);

		await denySlackApi(null);

		expect(await listWontExecute(restrictedCredential)).toEqual({ ids: [usesSlack.id], count: 1 });
	});

	test("judges each workflow by its owner project's credential policy", async () => {
		const restrictingProject = await createTeamProject('Restricts Slack API', owner);
		const otherProject = await createTeamProject('Allows Slack API', owner);
		const slack = await createCredential(SLACK_API);
		const restricted = await createWorkflowUsingCredentials([slack.id], restrictingProject);
		await createWorkflowUsingCredentials([slack.id], otherProject);

		await denySlackApi(restrictingProject.id);

		expect(await listWontExecute(restrictedCredential)).toEqual({ ids: [restricted.id], count: 1 });
		expect(await listWontExecute({ ...restrictedCredential, projectId: otherProject.id })).toEqual({
			ids: [],
			count: 0,
		});
	});

	test('judges the version each workflow runs', async () => {
		const slack = await createCredential(SLACK_API);
		const github = await createCredential(GITHUB_API);
		const publishedWithGithub = await createActiveWorkflow(
			{ nodes: [node(MANUAL_TRIGGER)] },
			owner,
		);
		await indexVersion(publishedWithGithub, publishedWithGithub.activeVersionId, 'credentialId', [
			github.id,
		]);
		await indexVersion(publishedWithGithub, null, 'credentialId', [slack.id]);
		const draftWithSlack = await createWorkflowUsingCredentials([slack.id], owner);

		await denySlackApi(null);

		expect(await listWontExecute(restrictedCredential)).toEqual({
			ids: [draftWithSlack.id],
			count: 1,
		});
	});

	test('counts a credential of a disabled node, as enforcement does', async () => {
		const slack = await createCredential(SLACK_API);
		const usesSlack = await createIndexedWorkflow([
			node(MANUAL_TRIGGER),
			slackNode(slack.id, { disabled: true }),
		]);

		await denySlackApi(null);

		expect(await listWontExecute(restrictedCredential)).toEqual({ ids: [usesSlack.id], count: 1 });
	});

	test('matches nothing when the license has lapsed, as enforcement stops too', async () => {
		const slack = await createCredential(SLACK_API);
		await createWorkflowUsingCredentials([slack.id], owner);
		await denySlackApi(null);

		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		expect(await listWontExecute(restrictedCredential)).toEqual({ ids: [], count: 0 });
	});
});

describe('GET /workflows with the missing credential filter', () => {
	const missingCredential = { causes: ['missingCredential' as const] };

	test('matches a workflow that uses a credential that no longer exists', async () => {
		const existing = await createCredential(GITHUB_API);
		const usesDeleted = await createWorkflowUsingCredentials(['deleted-credential-id'], owner);
		await createWorkflowUsingCredentials([existing.id], owner);

		expect(await listWontExecute(missingCredential)).toEqual({ ids: [usesDeleted.id], count: 1 });
	});

	test('leaves out a missing credential on a disabled node, as a run skips the node, until the node is enabled again', async () => {
		const disabledSlack = slackNode('deleted-credential-id', { disabled: true });
		const workflow = await createIndexedWorkflow([node(MANUAL_TRIGGER), disabledSlack]);

		expect(await listWontExecute(missingCredential)).toEqual({ ids: [], count: 0 });

		await indexDraft(workflow, [node(MANUAL_TRIGGER), { ...disabledSlack, disabled: false }]);

		expect(await listWontExecute(missingCredential)).toEqual({ ids: [workflow.id], count: 1 });
	});

	test('matches a workflow whose missing credential is also on an enabled node', async () => {
		const workflow = await createIndexedWorkflow([
			node(MANUAL_TRIGGER),
			slackNode('deleted-credential-id', { disabled: true }),
			slackNode('deleted-credential-id', { name: 'Enabled Slack' }),
		]);

		expect(await listWontExecute(missingCredential)).toEqual({ ids: [workflow.id], count: 1 });
	});

	test('matches a missing credential on an enabled sub-node of a disabled node, as the check before a run does', async () => {
		const agent = node('@n8n/n8n-nodes-langchain.agent', { name: 'AI Agent', disabled: true });
		const model = node('@n8n/n8n-nodes-langchain.lmChatOpenAi', {
			name: 'OpenAI Chat Model',
			credentials: { openAiApi: { id: 'deleted-credential-id', name: 'OpenAI' } },
		});
		const workflow = await createIndexedWorkflow([node(MANUAL_TRIGGER), agent, model], {
			[model.name]: {
				ai_languageModel: [[{ node: agent.name, type: 'ai_languageModel', index: 0 }]],
			},
		});

		expect(await listWontExecute(missingCredential)).toEqual({ ids: [workflow.id], count: 1 });
	});

	test('judges the disabled nodes of the version an active workflow runs', async () => {
		const disabledSlack = slackNode('deleted-credential-id', { disabled: true });
		const enabledSlack = { ...disabledSlack, disabled: false };
		const disabledWhenPublished = await createActiveWorkflow(
			{ nodes: [node(MANUAL_TRIGGER), disabledSlack] },
			owner,
		);
		const enabledWhenPublished = await createActiveWorkflow(
			{ nodes: [node(MANUAL_TRIGGER), enabledSlack] },
			owner,
		);
		// The drafts have the opposite state, so only the published rows can decide.
		await indexDraft(disabledWhenPublished, [node(MANUAL_TRIGGER), enabledSlack]);
		await indexDraft(enabledWhenPublished, [node(MANUAL_TRIGGER), disabledSlack]);
		for (const workflow of [disabledWhenPublished, enabledWhenPublished]) {
			await Container.get(WorkflowIndexService).updateIndexForPublished(
				workflow,
				workflow.versionId,
				workflow.nodes,
			);
		}

		expect(await listWontExecute(missingCredential)).toEqual({
			ids: [enabledWhenPublished.id],
			count: 1,
		});
	});

	test('leaves out a disabled node of a workflow indexed by an older indexer, after the rebuild on server start', async () => {
		const workflow = await createWorkflow(
			{ nodes: [node(MANUAL_TRIGGER), slackNode('deleted-credential-id', { disabled: true })] },
			owner,
		);
		await indexVersion(workflow, null, 'credentialId', ['deleted-credential-id']);
		// Version 3 is the last index version without the `disabled` flag. A literal, not the
		// constant minus 1, so this test fails if the version bump is reverted.
		await Container.get(DataSource)
			.getRepository(WorkflowDependency)
			.update({ workflowId: workflow.id }, { indexVersionId: 3 });
		expect(await listWontExecute(missingCredential)).toEqual({ ids: [workflow.id], count: 1 });

		await Container.get(WorkflowIndexService).buildIndex();

		expect(await listWontExecute(missingCredential)).toEqual({ ids: [], count: 0 });
	});

	test('still matches when the license has lapsed, as the run still fails', async () => {
		const usesDeleted = await createWorkflowUsingCredentials(['deleted-credential-id'], owner);

		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		expect(await listWontExecute(missingCredential)).toEqual({ ids: [usesDeleted.id], count: 1 });
	});

	test('keeps the folders when the list includes them', async () => {
		const project = await createTeamProject('Missing credential folders', owner);
		const folder = await createFolder(project);
		const usesDeleted = await createWorkflowUsingCredentials(['deleted-credential-id'], project);

		expect(
			await listWontExecute({ ...missingCredential, projectId: project.id, includeFolders: true }),
		).toEqual({ ids: [folder.id, usesDeleted.id].sort(), count: 2 });
	});
});

describe('GET /workflows with several causes', () => {
	test('returns a workflow that matches any selected cause, once', async () => {
		const slack = await createCredential(SLACK_API);
		const restrictedNode = await createWorkflow({ nodes: [node(SLACK)] }, owner);
		const restrictedCredential = await createWorkflowUsingCredentials([slack.id], owner);
		const both = await createWorkflowUsingCredentials([slack.id, 'deleted-credential-id'], owner);
		await createWorkflow({ nodes: [node(MANUAL_TRIGGER)] }, owner);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);
		await denySlackApi(null);

		expect(
			await listWontExecute({
				causes: ['restrictedNode', 'restrictedCredential', 'missingCredential'],
			}),
		).toEqual({
			ids: [restrictedNode.id, restrictedCredential.id, both.id].sort(),
			count: 3,
		});
	});

	test('tags each listed workflow with the causes that block it', async () => {
		const slack = await createCredential(SLACK_API);
		const restrictedNode = await createWorkflow({ nodes: [node(SLACK)] }, owner);
		const restrictedCredential = await createWorkflowUsingCredentials([slack.id], owner);
		const both = await createWorkflowUsingCredentials([slack.id, 'deleted-credential-id'], owner);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);
		await denySlackApi(null);

		const filter = JSON.stringify({
			executionBlockedBy: ['restrictedNode', 'restrictedCredential', 'missingCredential'],
		});
		const response = await ownerAgent.get('/workflows').query({ filter }).expect(200);
		expect(executionBlockedByOfEach(response.body)).toEqual({
			[restrictedNode.id]: ['restrictedNode'],
			[restrictedCredential.id]: ['restrictedCredential'],
			[both.id]: ['restrictedCredential', 'missingCredential'],
		});
	});

	test('counts the listed workflows that each cause matches', async () => {
		const slack = await createCredential(SLACK_API);
		await createWorkflow({ nodes: [node(SLACK)] }, owner);
		await createWorkflowUsingCredentials([slack.id], owner);
		await createWorkflowUsingCredentials([slack.id, 'deleted-credential-id'], owner);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);
		await denySlackApi(null);

		expect(
			await countEachCause({
				executionBlockedBy: ['restrictedNode', 'restrictedCredential', 'missingCredential'],
			}),
		).toEqual({ restrictedNode: 1, restrictedCredential: 2, missingCredential: 1 });
	});

	test('counts each cause with the other filters of the list', async () => {
		const project = await createTeamProject('Missing credentials', owner);
		await createWorkflow({ nodes: [node(SLACK)] }, owner);
		await createWorkflowUsingCredentials(['deleted-credential-id'], project);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);

		expect(
			await countEachCause({
				executionBlockedBy: ['restrictedNode', 'missingCredential'],
				projectId: project.id,
			}),
		).toEqual({ restrictedNode: 0, missingCredential: 1 });
	});

	test('gives the count of the list to the only selected cause', async () => {
		await createWorkflowUsingCredentials(['deleted-credential-id'], owner);

		expect(await countEachCause({ executionBlockedBy: ['missingCredential'] })).toEqual({
			missingCredential: 1,
		});
	});
});

describe('GET /workflows with the filter, for a member', () => {
	test('lists and counts only the workflows that the member can see', async () => {
		const member = await createMember();
		const memberProject = await createTeamProject('Member project', owner);
		const otherProject = await createTeamProject('Other project', owner);
		await linkUserToProject(member, memberProject, 'project:editor');
		const restrictedNode = await createWorkflow({ nodes: [node(SLACK)] }, memberProject);
		const missingCredential = await createWorkflowUsingCredentials(
			['deleted-credential-id'],
			memberProject,
		);
		await createWorkflow({ nodes: [node(SLACK)] }, otherProject);
		await createWorkflowUsingCredentials(['deleted-credential-id'], otherProject);

		await ownerAgent.put('/node-type-policies/instance').send(denySlack).expect(200);

		const response = await testServer
			.authAgentFor(member)
			.get('/workflows')
			.query({
				filter: JSON.stringify({ executionBlockedBy: ['restrictedNode', 'missingCredential'] }),
			})
			.expect(200);

		expect(response.body.data.map(({ id }: { id: string }) => id).sort()).toEqual(
			[restrictedNode.id, missingCredential.id].sort(),
		);
		expect(response.body.count).toBe(2);
		expect(response.body.executionBlockedCounts).toEqual({
			restrictedNode: 1,
			missingCredential: 1,
		});
		expect(executionBlockedByOfEach(response.body)).toEqual({
			[restrictedNode.id]: ['restrictedNode'],
			[missingCredential.id]: ['missingCredential'],
		});
	});
});

async function countEachCause(filter: Record<string, unknown>) {
	const response = await ownerAgent
		.get('/workflows')
		.query({ filter: JSON.stringify(filter) })
		.expect(200);

	return response.body.executionBlockedCounts;
}

describe('RestrictedWorkflowRepository', () => {
	test('matches each project by its own outcome, however many projects have one', async () => {
		const grouped = await createTeamProject('Own outcome', owner);
		const allowlist = await createTeamProject('Allowlist', owner);
		const shared = await createTeamProject('Shared outcome', owner);
		const restrictsNothing = await createTeamProject('Restricts nothing', owner);
		const groupedSlack = await createWorkflow({ nodes: [node(SLACK)] }, grouped);
		const groupedHttp = await createWorkflow({ nodes: [node(HTTP_REQUEST)] }, grouped);
		const allowlistSlack = await createWorkflow({ nodes: [node(SLACK)] }, allowlist);
		const allowlistManual = await createWorkflow({ nodes: [node(MANUAL_TRIGGER)] }, allowlist);
		const sharedHttp = await createWorkflow({ nodes: [node(HTTP_REQUEST)] }, shared);
		const sharedSlack = await createWorkflow({ nodes: [node(SLACK)] }, shared);
		const unrestrictedHttp = await createWorkflow(
			{ nodes: [node(HTTP_REQUEST)] },
			restrictsNothing,
		);

		const otherOutcomes = Array.from({ length: 1000 }, (_, outcome) => ({
			projectIds: [uuid()],
			types: Array.from({ length: 70 }, (_, type) => `n8n-nodes-base.other${outcome}x${type}`),
		}));
		const typesInUse = [
			MANUAL_TRIGGER,
			SLACK,
			HTTP_REQUEST,
			...otherOutcomes.flatMap(({ types }) => types),
		];
		const byProjects = [
			...otherOutcomes,
			{ projectIds: [grouped.id], types: [SLACK] },
			{ projectIds: [restrictsNothing.id], types: [] },
			{
				projectIds: [allowlist.id],
				types: typesInUse.filter((type) => type !== MANUAL_TRIGGER),
			},
		];

		const workflows = await Container.get(WorkflowRepository).getMany(
			[
				groupedSlack,
				groupedHttp,
				allowlistSlack,
				allowlistManual,
				sharedHttp,
				sharedSlack,
				unrestrictedHttp,
			].map(({ id }) => id),
			{
				workflowIdsIn: Container.get(RestrictedWorkflowRepository).restrictedNodeWorkflowIdsQuery(
					{
						shared: [HTTP_REQUEST],
						byProjects,
						typesInUse,
					},
					{},
				),
			},
		);

		expect(workflows.map(({ id }) => id).sort()).toEqual(
			[groupedSlack.id, allowlistSlack.id, sharedHttp.id].sort(),
		);
	});
});
