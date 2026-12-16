import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { EventService } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import type { Folder, Project, User } from '@n8n/db';
import {
	SharedWorkflowRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { v4 as uuid } from 'uuid';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { WorkflowReviewPolicyService } from '@/services/workflow-review-policy.service';
import { WorkflowValidationService } from '@/workflows/workflow-validation.service';
import { createFolder } from '@test-integration/db/folders';
import { addApiKey } from '@test-integration/db/users';
import { createWorkflowHistoryItem } from '@test-integration/db/workflow-history';
import type { SuperAgentTest } from '@test-integration/types';
import * as utils from '@test-integration/utils';

import {
	REVIEW_TABLES,
	seedReview,
	seedReviewActors,
	stubWorkflowValidation,
} from './support/workflow-review-test-data';

const activeWorkflowManager = mockInstance(ActiveWorkflowManager);
const workflowValidationService = mockInstance(WorkflowValidationService);

const testServer = utils.setupTestServer({
	endpointGroups: ['workflow-reviews', 'workflows', 'folder', 'publicApi'],
	enabledFeatures: ['feat:workflowReviews', 'feat:folders'],
	modules: ['workflow-reviews'],
});

let owner: User;
let member: User;
let ownerProject: Project;
let teamProject: Project;
let ownerAgent: SuperAgentTest;
let memberAgent: SuperAgentTest;

let policyService: WorkflowReviewPolicyService;
let deactivatedEvents: Array<RelayEventMap['workflow-deactivated']>;

const workflowsConfig = Container.get(WorkflowsConfig);
const originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;

const recordDeactivation = (event: RelayEventMap['workflow-deactivated']) =>
	deactivatedEvents.push(event);

beforeAll(async () => {
	workflowsConfig.useWorkflowPublicationService = false;
	await utils.initNodeTypes();
	policyService = Container.get(WorkflowReviewPolicyService);
	Container.get(EventService).on('workflow-deactivated', recordDeactivation);
});

afterAll(() => {
	workflowsConfig.useWorkflowPublicationService = originalUseWorkflowPublicationService;
	Container.get(EventService).off('workflow-deactivated', recordDeactivation);
});

beforeEach(async () => {
	vi.clearAllMocks();
	testServer.license.enable('feat:workflowReviews');
	await testDb.truncate([...REVIEW_TABLES, 'Folder']);
	await policyService.update({ enabled: true, alwaysRequired: false });
	stubWorkflowValidation(workflowValidationService);
	deactivatedEvents = [];

	({ owner, member, ownerProject, teamProject, ownerAgent, memberAgent } = await seedReviewActors(
		testServer.authAgentFor,
	));
});

afterEach(() => {
	vi.restoreAllMocks();
});

const requireProjectApproval = async () =>
	await ownerAgent
		.patch(`/projects/${teamProject.id}/workflow-review-settings`)
		.send({ requiredByProject: true })
		.expect(200);

/** A published workflow whose draft is newer than its live version. */
async function createPublishedWorkflow(
	ownerOrProject: User | Project,
	attributes: { name?: string; parentFolder?: Folder } = {},
) {
	const draftVersionId = uuid();
	const liveVersionId = uuid();
	const workflow = await createWorkflow(
		{ versionId: draftVersionId, ...attributes },
		ownerOrProject,
	);
	await createWorkflowHistoryItem(workflow.id, { versionId: liveVersionId });
	await createWorkflowHistoryItem(workflow.id, { versionId: draftVersionId });
	await setActiveVersion(workflow.id, liveVersionId);
	return { workflow, liveVersionId, draftVersionId };
}

async function approveInProject(project: Project, workflowId: string, versionId: string) {
	await seedReview({
		projectId: project.id,
		workflowId,
		versionId,
		author: owner,
		state: 'closed',
		decision: 'approved',
	});
}

const publishedVersionOf = async (workflowId: string) =>
	(await Container.get(WorkflowRepository).findOneByOrFail({ id: workflowId })).activeVersionId;

const ownerProjectIdOf = async (workflowId: string) =>
	(
		await Container.get(SharedWorkflowRepository).findOneByOrFail({
			workflowId,
			role: 'workflow:owner',
		})
	).projectId;

const deactivationRecordsOf = async (workflowId: string) =>
	await Container.get(WorkflowPublishHistoryRepository).findBy({
		workflowId,
		event: 'deactivated',
	});

const moveWorkflow = (agent: SuperAgentTest, workflowId: string, body: object) =>
	agent.put(`/workflows/${workflowId}/transfer`).send(body);

describe('moving a published workflow into a project that requires reviews', () => {
	test('unpublishes the workflow when its live version has no approved review there', async () => {
		const { workflow, liveVersionId } = await createPublishedWorkflow(owner);
		await requireProjectApproval();

		const response = await moveWorkflow(ownerAgent, workflow.id, {
			destinationProjectId: teamProject.id,
		}).expect(200);

		expect(response.body.data).toEqual({ reviewRequired: true });
		expect(await ownerProjectIdOf(workflow.id)).toBe(teamProject.id);
		expect(await publishedVersionOf(workflow.id)).toBeNull();
		expect(await deactivationRecordsOf(workflow.id)).toEqual([
			expect.objectContaining({ versionId: liveVersionId, userId: owner.id }),
		]);
		expect(deactivatedEvents).toEqual([
			expect.objectContaining({
				workflowId: workflow.id,
				deactivatedVersionId: liveVersionId,
				reason: 'review-required',
				projectId: teamProject.id,
				publicApi: false,
				workflow: expect.objectContaining({ activeVersionId: null }),
			}),
		]);
		expect(activeWorkflowManager.add).not.toHaveBeenCalled();

		const publish = await ownerAgent
			.post(`/workflows/${workflow.id}/activate`)
			.send({ versionId: liveVersionId })
			.expect(409);
		expect(publish.body.meta.reason).toBe('review_required');
	});

	test('keeps the workflow published when its live version has an approved review there', async () => {
		const { workflow, liveVersionId } = await createPublishedWorkflow(owner);
		await requireProjectApproval();
		await approveInProject(teamProject, workflow.id, liveVersionId);

		const response = await moveWorkflow(ownerAgent, workflow.id, {
			destinationProjectId: teamProject.id,
		}).expect(200);

		expect(response.body).toEqual({});
		expect(await publishedVersionOf(workflow.id)).toBe(liveVersionId);
		expect(activeWorkflowManager.add).toHaveBeenCalledWith(
			workflow.id,
			'update',
			undefined,
			expect.anything(),
		);
		expect(deactivatedEvents).toEqual([]);
	});

	test.each([
		['only its draft has an approved review there', 'personal-draft'],
		['its live version has an approved review only in the source project', 'team-live'],
	] as const)('unpublishes the workflow a project editor moves when %s', async (_case, setup) => {
		let workflowId: string;
		if (setup === 'personal-draft') {
			const { workflow, draftVersionId } = await createPublishedWorkflow(member);
			await approveInProject(teamProject, workflow.id, draftVersionId);
			workflowId = workflow.id;
		} else {
			const sourceProject = await createTeamProject('Source project', owner);
			await linkUserToProject(member, sourceProject, 'project:admin');
			const { workflow, liveVersionId } = await createPublishedWorkflow(sourceProject);
			await approveInProject(sourceProject, workflow.id, liveVersionId);
			workflowId = workflow.id;
		}
		await requireProjectApproval();

		const response = await moveWorkflow(memberAgent, workflowId, {
			destinationProjectId: teamProject.id,
		}).expect(200);

		expect(response.body.data).toEqual({ reviewRequired: true });
		expect(await publishedVersionOf(workflowId)).toBeNull();
	});

	test.each([
		['the destination requires no review', 'none'],
		['the destination is a personal space', 'personal'],
		['workflow reviews are off', 'off'],
	] as const)('keeps the workflow published when %s', async (_case, setup) => {
		const source = setup === 'personal' ? teamProject : ownerProject;
		const destination = setup === 'personal' ? ownerProject : teamProject;
		if (setup === 'personal') await policyService.update({ alwaysRequired: true });
		if (setup === 'off') {
			await requireProjectApproval();
			await policyService.update({ enabled: false });
		}
		const { workflow, liveVersionId } = await createPublishedWorkflow(source);

		const response = await moveWorkflow(ownerAgent, workflow.id, {
			destinationProjectId: destination.id,
		}).expect(200);

		expect(response.body).toEqual({});
		expect(await ownerProjectIdOf(workflow.id)).toBe(destination.id);
		expect(await publishedVersionOf(workflow.id)).toBe(liveVersionId);
		expect(deactivatedEvents).toEqual([]);
	});

	test('keeps the workflow published when it moves to a folder of its own project', async () => {
		await requireProjectApproval();
		const folder = await createFolder(teamProject);
		const { workflow, liveVersionId } = await createPublishedWorkflow(teamProject);

		const response = await moveWorkflow(ownerAgent, workflow.id, {
			destinationProjectId: teamProject.id,
			destinationParentFolderId: folder.id,
		}).expect(200);

		expect(response.body).toEqual({});
		expect(await publishedVersionOf(workflow.id)).toBe(liveVersionId);
	});

	test('applies the rule to a public API move and keeps the empty response', async () => {
		const { workflow, liveVersionId } = await createPublishedWorkflow(owner);
		await requireProjectApproval();
		const { apiKey } = await addApiKey(owner);

		await testServer
			.publicApiAgentWithApiKey(apiKey)
			.put(`/workflows/${workflow.id}/transfer`)
			.send({ destinationProjectId: teamProject.id })
			.expect(204);

		expect(await publishedVersionOf(workflow.id)).toBeNull();
		expect(deactivatedEvents).toEqual([
			expect.objectContaining({
				workflowId: workflow.id,
				deactivatedVersionId: liveVersionId,
				reason: 'review-required',
				publicApi: 'other',
				source: 'api',
			}),
		]);
	});
});

describe('moving a folder into a project that requires reviews', () => {
	test('previews and unpublishes only the published workflows without an approved review there', async () => {
		await requireProjectApproval();
		const folder = await createFolder(ownerProject);
		const unapproved = await createPublishedWorkflow(ownerProject, {
			name: 'Unapproved',
			parentFolder: folder,
		});
		const approved = await createPublishedWorkflow(ownerProject, {
			name: 'Approved',
			parentFolder: folder,
		});
		await approveInProject(teamProject, approved.workflow.id, approved.liveVersionId);
		const draftOnly = await createWorkflow({ name: 'Draft only', parentFolder: folder }, owner);
		const expected = [{ id: unapproved.workflow.id, name: 'Unapproved', reviewRequired: true }];

		const preview = await ownerAgent
			.get(`/projects/${ownerProject.id}/folders/${folder.id}/transfer-preview`)
			.query({ destinationProjectId: teamProject.id })
			.expect(200);
		const move = await ownerAgent
			.put(`/projects/${ownerProject.id}/folders/${folder.id}/transfer`)
			.send({ destinationProjectId: teamProject.id, destinationParentFolderId: '0' })
			.expect(200);

		expect(preview.body.data.workflowsToUnpublish).toEqual(expected);
		expect(move.body.data).toEqual({ unpublishedWorkflows: expected });
		expect(await publishedVersionOf(unapproved.workflow.id)).toBeNull();
		expect(await publishedVersionOf(approved.workflow.id)).toBe(approved.liveVersionId);
		expect(await publishedVersionOf(draftOnly.id)).toBeNull();
	});
});

describe('previewing a workflow move into a project that requires reviews', () => {
	test.each([
		['no version has an approved review', 'none', true],
		['only the draft has an approved review', 'draft', true],
		['the live version has an approved review', 'live', false],
	] as const)('says the move unpublishes when %s: %s', async (_case, approved, unpublishes) => {
		const { workflow, liveVersionId, draftVersionId } = await createPublishedWorkflow(owner);
		await requireProjectApproval();
		if (approved === 'draft') await approveInProject(teamProject, workflow.id, draftVersionId);
		if (approved === 'live') await approveInProject(teamProject, workflow.id, liveVersionId);

		const response = await ownerAgent
			.get(`/workflows/${workflow.id}/transfer-preview`)
			.query({ destinationProjectId: teamProject.id })
			.expect(200);

		expect(response.body.data).toEqual({
			restricted: [],
			unpublishReasons: [],
			checkFailed: false,
			...(unpublishes && { reviewRequired: true }),
		});
	});
});

describe('a move that cannot apply the review rule', () => {
	test.each([
		[
			'the published version changes during a workflow move',
			async () => {
				const { workflow } = await createPublishedWorkflow(owner);
				const otherVersionId = uuid();
				await createWorkflowHistoryItem(workflow.id, { versionId: otherVersionId });
				activeWorkflowManager.remove.mockImplementationOnce(async (workflowId) => {
					await setActiveVersion(workflowId, otherVersionId);
				});
				return {
					workflowIds: [workflow.id],
					move: async () =>
						await moveWorkflow(ownerAgent, workflow.id, { destinationProjectId: teamProject.id }),
					status: 400,
				};
			},
		],
		[
			'the unpublish write fails during a folder move',
			async () => {
				const folder = await createFolder(ownerProject);
				const first = await createPublishedWorkflow(ownerProject, { parentFolder: folder });
				const second = await createPublishedWorkflow(ownerProject, { parentFolder: folder });
				vi.spyOn(
					Container.get(WorkflowPublishHistoryRepository),
					'addRecord',
				).mockRejectedValueOnce(new Error('write failed'));
				return {
					workflowIds: [first.workflow.id, second.workflow.id],
					move: async () =>
						await ownerAgent
							.put(`/projects/${ownerProject.id}/folders/${folder.id}/transfer`)
							.send({ destinationProjectId: teamProject.id, destinationParentFolderId: '0' }),
					status: 500,
				};
			},
		],
	])('moves nothing and registers the triggers again when %s', async (_case, arrange) => {
		await requireProjectApproval();
		const { workflowIds, move, status } = await arrange();

		const response = await move();

		expect(response.status).toBe(status);
		for (const workflowId of workflowIds) {
			expect(await ownerProjectIdOf(workflowId)).toBe(ownerProject.id);
			expect(await publishedVersionOf(workflowId)).not.toBeNull();
			expect(await deactivationRecordsOf(workflowId)).toEqual([]);
			expect(activeWorkflowManager.add).toHaveBeenCalledWith(workflowId, 'update');
		}
		expect(deactivatedEvents).toEqual([]);
	});
});
