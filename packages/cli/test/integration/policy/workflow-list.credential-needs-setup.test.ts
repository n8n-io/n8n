import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	randomCredentialPayload,
	testDb,
} from '@n8n/backend-test-utils';
import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import { CredentialsRepository, WorkflowRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { RestrictedWorkflowRepository } from '@/modules/type-availability-policies/database/repositories/restricted-workflow.repository';

import { saveCredential } from '../shared/db/credentials';
import { createFolder } from '../shared/db/folders';
import { createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';
import { reloadPolicySnapshot } from './shared/policy-snapshot';
import { indexVersion } from './shared/workflow-index';

const testServer = utils.setupTestServer({
	endpointGroups: ['workflows', 'credentials', 'type-availability-policies'],
	modules: ['policy-infrastructure', 'type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

let owner: User;
let ownerAgent: SuperAgentTest;

async function credentialWith(
	data: ICredentialDataDecryptedObject,
	{ isResolvable = false, type }: { isResolvable?: boolean; type?: string } = {},
) {
	return await saveCredential(
		{ ...randomCredentialPayload({ isResolvable, type }), data },
		{ user: owner, role: 'credential:owner' },
	);
}

async function listBlockedBy(
	causes: WorkflowExecutionBlockCause[],
	{ agent = ownerAgent, projectId }: { agent?: SuperAgentTest; projectId?: string } = {},
) {
	const filter = JSON.stringify({ executionBlockedBy: causes, ...(projectId && { projectId }) });
	const response = await agent
		.get('/workflows')
		.query({ filter, ...(projectId && { includeFolders: true }) })
		.expect(200);

	return {
		ids: response.body.data.map((row: { id: string }) => row.id).sort(),
		count: response.body.count,
		counts: response.body.executionBlockedCounts,
	};
}

const listNeedsSetup = async () => {
	const { ids, count } = await listBlockedBy(['credentialNeedsSetup']);
	return { ids, count };
};

const SLACK = 'n8n-nodes-base.slack';

async function restrictSlack() {
	await ownerAgent
		.put('/node-type-policies/instance')
		.send({
			rules: [{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } }],
			defaultAction: 'allow',
			version: 0,
		})
		.expect(200);
}

beforeAll(async () => {
	await utils.initCredentialsTypes();

	// A required field with a non-empty default, like Ollama's base URL: the editor stores no
	// value for it when the user leaves it untouched, but a run still fills the default in.
	Container.get(LoadNodesAndCredentials).loaded.credentials.ollamaApi = {
		sourcePath: '',
		type: {
			name: 'ollamaApi',
			displayName: 'Ollama',
			properties: [
				{
					displayName: 'Base URL',
					name: 'baseUrl',
					type: 'string',
					required: true,
					default: 'http://localhost:11434',
				},
				{
					displayName: 'API Key',
					name: 'apiKey',
					type: 'string',
					required: false,
					default: '',
				},
			],
		},
	};

	owner = await createOwner();
	ownerAgent = testServer.authAgentFor(owner);
});

afterEach(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
		'WorkflowDependency',
		'SharedWorkflow',
		'WorkflowPublishedVersion',
		'WorkflowPublishHistory',
		'WorkflowEntity',
		'WorkflowHistory',
		'SharedCredentials',
		'CredentialsEntity',
		'Folder',
	]);
	await reloadPolicySnapshot();
	testServer.license.enable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
});

describe('GET /workflows with the credential needs setup filter', () => {
	test('matches the version each workflow runs, in the page and in the count', async () => {
		const empty = await credentialWith({ accessToken: '' });
		const filled = await credentialWith({ accessToken: 'token' });

		const draftWithEmpty = await createWorkflow({}, owner);
		await indexVersion(draftWithEmpty, null, 'credentialId', [empty.id]);

		const publishedWithEmpty = await createActiveWorkflow({}, owner);
		await indexVersion(publishedWithEmpty, publishedWithEmpty.activeVersionId, 'credentialId', [
			empty.id,
			filled.id,
		]);

		const onlyDraftWithEmpty = await createActiveWorkflow({}, owner);
		await indexVersion(onlyDraftWithEmpty, null, 'credentialId', [empty.id]);
		await indexVersion(onlyDraftWithEmpty, onlyDraftWithEmpty.activeVersionId, 'credentialId', [
			filled.id,
		]);

		const withFilled = await createWorkflow({}, owner);
		await indexVersion(withFilled, null, 'credentialId', [filled.id]);

		expect(await listNeedsSetup()).toEqual({
			ids: [draftWithEmpty.id, publishedWithEmpty.id].sort(),
			count: 2,
		});
	});

	test('no longer matches a workflow once its credential gets data', async () => {
		const empty = await credentialWith({});
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', [empty.id]);
		expect(await listNeedsSetup()).toEqual({ ids: [workflow.id], count: 1 });

		await ownerAgent
			.patch(`/credentials/${empty.id}`)
			.send({ name: empty.name, type: empty.type, data: { accessToken: 'token' } })
			.expect(200);

		expect(await listNeedsSetup()).toEqual({ ids: [], count: 0 });
	});

	test('never matches a private credential, which has no data of its own', async () => {
		const privateCredential = await credentialWith({}, { isResolvable: true });
		const empty = await credentialWith({});

		const onlyPrivate = await createWorkflow({}, owner);
		await indexVersion(onlyPrivate, null, 'credentialId', [privateCredential.id]);

		const privateAndEmpty = await createWorkflow({}, owner);
		await indexVersion(privateAndEmpty, null, 'credentialId', [privateCredential.id, empty.id]);

		expect(await listNeedsSetup()).toEqual({ ids: [privateAndEmpty.id], count: 1 });
	});

	test('does not match a credential left at its type defaults, which a run fills in', async () => {
		// Ollama's base URL is required but has a default, so the editor stores no value for it
		// when the user leaves it untouched; a run still fills the default in and connects.
		const defaulted = await credentialWith({}, { type: 'ollamaApi' });
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', [defaulted.id]);

		expect(await listNeedsSetup()).toEqual({ ids: [], count: 0 });
	});

	test('does not match a credential that no longer exists', async () => {
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', ['deleted-credential']);

		expect(await listNeedsSetup()).toEqual({ ids: [], count: 0 });
	});

	test('counts a credential whose stored data cannot be read as one that needs setup', async () => {
		const unreadable = await credentialWith({ accessToken: 'token' });
		await Container.get(CredentialsRepository).update(unreadable.id, { data: 'not encrypted' });
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', [unreadable.id]);

		expect(await listNeedsSetup()).toEqual({ ids: [workflow.id], count: 1 });
	});

	test('still matches when the license has lapsed, as the run still fails', async () => {
		const empty = await credentialWith({});
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', [empty.id]);

		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		expect(await listNeedsSetup()).toEqual({ ids: [workflow.id], count: 1 });
	});
});

describe('GET /credentials agrees with the credential needs setup filter', () => {
	const listItem = async (id: string) => {
		const response = await ownerAgent
			.get('/credentials')
			.query({ includeData: true, includeScopes: true })
			.expect(200);

		return response.body.data.find((item: { id: string }) => item.id === id);
	};

	test('does not mark a credential left at its type defaults, and the filter does not match it', async () => {
		const defaulted = await credentialWith({}, { type: 'ollamaApi' });
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', [defaulted.id]);

		expect((await listItem(defaulted.id)).needsSetup).toBe(false);
		expect(await listNeedsSetup()).toEqual({ ids: [], count: 0 });
	});

	test('marks a credential with no data, and the filter matches it', async () => {
		const empty = await credentialWith({});
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', [empty.id]);

		expect((await listItem(empty.id)).needsSetup).toBe(true);
		expect(await listNeedsSetup()).toEqual({ ids: [workflow.id], count: 1 });
	});

	test('marks a credential whose stored data cannot be read, and the filter matches it', async () => {
		const unreadable = await credentialWith({ accessToken: 'token' });
		await Container.get(CredentialsRepository).update(unreadable.id, { data: 'not encrypted' });
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', [unreadable.id]);

		expect((await listItem(unreadable.id)).needsSetup).toBe(true);
		expect(await listNeedsSetup()).toEqual({ ids: [workflow.id], count: 1 });
	});
});

describe('GET /workflows with the credential needs setup filter and other causes', () => {
	test('returns a workflow that matches any selected cause, once, and counts each cause', async () => {
		const empty = await credentialWith({});

		const needsSetup = await createWorkflow({}, owner);
		await indexVersion(needsSetup, null, 'credentialId', [empty.id]);

		const restricted = await createWorkflow({}, owner);
		await indexVersion(restricted, null, 'nodeType', [SLACK]);
		await restrictSlack();

		const needsSetupAndMissing = await createWorkflow({}, owner);
		await indexVersion(needsSetupAndMissing, null, 'credentialId', [
			empty.id,
			'deleted-credential',
		]);

		await createWorkflow({}, owner);

		expect(
			await listBlockedBy(['restrictedNode', 'missingCredential', 'credentialNeedsSetup']),
		).toEqual({
			ids: [needsSetup.id, restricted.id, needsSetupAndMissing.id].sort(),
			count: 3,
			counts: { restrictedNode: 1, missingCredential: 1, credentialNeedsSetup: 2 },
		});
	});

	test('returns only the matching workflows that the user can read', async () => {
		const member = await createMember();
		const memberProject = await createTeamProject('Member project', owner);
		await linkUserToProject(member, memberProject, 'project:editor');
		const empty = await credentialWith({});

		const readableNeedsSetup = await createWorkflow({}, memberProject);
		await indexVersion(readableNeedsSetup, null, 'credentialId', [empty.id]);
		await createWorkflow({}, memberProject);

		const unreadableNeedsSetup = await createWorkflow({}, owner);
		await indexVersion(unreadableNeedsSetup, null, 'credentialId', [empty.id]);
		const unreadableRestricted = await createWorkflow({}, owner);
		await indexVersion(unreadableRestricted, null, 'nodeType', [SLACK]);
		await restrictSlack();

		const { ids, count } = await listBlockedBy(['restrictedNode', 'credentialNeedsSetup'], {
			agent: testServer.authAgentFor(member),
		});

		expect({ ids, count }).toEqual({ ids: [readableNeedsSetup.id], count: 1 });
	});

	test('keeps the folders when the list includes them', async () => {
		const project = await createTeamProject('With folders', owner);
		const folder = await createFolder(project);
		const empty = await credentialWith({});

		const needsSetup = await createWorkflow({}, project);
		await indexVersion(needsSetup, null, 'credentialId', [empty.id]);
		const restricted = await createWorkflow({}, project);
		await indexVersion(restricted, null, 'nodeType', [SLACK]);
		await restrictSlack();
		await createWorkflow({}, project);

		const { ids, count } = await listBlockedBy(['restrictedNode', 'credentialNeedsSetup'], {
			projectId: project.id,
		});

		expect({ ids, count }).toEqual({
			ids: [folder.id, needsSetup.id, restricted.id].sort(),
			count: 3,
		});
	});
});

describe('RestrictedWorkflowRepository.credentialNeedsSetupWorkflowIdsQuery', () => {
	test('binds the credential ids as one parameter, whatever their number', () => {
		const repository = Container.get(RestrictedWorkflowRepository);
		const manyIds = Array.from({ length: 100_000 }, (_, index) => `credential-${index}`);

		const one = repository.credentialNeedsSetupWorkflowIdsQuery(['credential-0'], {});
		const many = repository.credentialNeedsSetupWorkflowIdsQuery(manyIds, {});

		expect(many.query).toBe(one.query);
		expect(Object.keys(many.parameters).sort()).toEqual(Object.keys(one.parameters).sort());
	});

	test('selects the workflows whose running version uses one of the credentials', async () => {
		const workflow = await createWorkflow({}, owner);
		await indexVersion(workflow, null, 'credentialId', ['credential-1']);
		const other = await createWorkflow({}, owner);
		await indexVersion(other, null, 'credentialId', ['credential-2']);

		const workflows = await Container.get(WorkflowRepository).getMany([workflow.id, other.id], {
			workflowIdsIn: Container.get(
				RestrictedWorkflowRepository,
			).credentialNeedsSetupWorkflowIdsQuery(['credential-1'], {}),
		});

		expect(workflows.map(({ id }) => id)).toEqual([workflow.id]);
	});
});
