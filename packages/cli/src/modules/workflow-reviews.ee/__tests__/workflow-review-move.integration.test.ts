import {
	createTeamProject,
	createWorkflow,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { EventService } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import type { Folder, Project, User } from '@n8n/db';
import {
	SharedWorkflowRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import type {
	PolicyCheckResult,
	RegisteredPolicyCheck,
	WorkflowPublishContext,
} from '@n8n/decorators';
import { PolicyCheck, PolicyCheckMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { v4 as uuid } from 'uuid';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { WorkflowReviewPolicyService } from '@/services/workflow-review-policy.service';
import { WorkflowPublicationNotifier } from '@/workflows/publication/workflow-publication-notifier';
import { WorkflowValidationService } from '@/workflows/workflow-validation.service';
import { createFolder } from '@test-integration/db/folders';
import { addApiKey } from '@test-integration/db/users';
import { createWorkflowHistoryItem } from '@test-integration/db/workflow-history';
import type { SuperAgentTest } from '@test-integration/types';
import * as utils from '@test-integration/utils';

import {
	REVIEW_TABLES,
	type SeedReviewOptions,
	seedReview,
	seedReviewActors,
	stubWorkflowValidation,
} from './support/workflow-review-test-data';

const PUBLISH_CHECK_ID = 'test-publish-deny';
const publishRefusingProjectIds = new Set<string>();

@PolicyCheck()
class PublishDenyCheck implements RegisteredPolicyCheck {
	readonly id = PUBLISH_CHECK_ID;

	async onWorkflowPublish({ projectId }: WorkflowPublishContext): Promise<PolicyCheckResult> {
		if (projectId === null || !publishRefusingProjectIds.has(projectId)) return { violations: [] };
		return {
			violations: [
				{
					kind: 'test-publish-denied',
					checkId: this.id,
					message: 'Publishing is blocked',
					scope: 'project',
					projectId,
				},
			],
		};
	}
}

const activeWorkflowManager = mockInstance(ActiveWorkflowManager);
const workflowValidationService = mockInstance(WorkflowValidationService);

const testServer = utils.setupTestServer({
	endpointGroups: ['workflow-reviews', 'workflows', 'folder', 'publicApi'],
	enabledFeatures: ['feat:workflowReviews', 'feat:folders'],
	modules: ['workflow-reviews', 'policy-infrastructure'],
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
	expect(Container.get(PolicyCheckMetadata).getClasses()).toContain(PublishDenyCheck);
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
	publishRefusingProjectIds.clear();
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

async function reviewInProject(
	project: Project,
	workflowId: string,
	versionId: string,
	review: Pick<SeedReviewOptions, 'state' | 'decision'> = { state: 'closed', decision: 'approved' },
) {
	await seedReview({ projectId: project.id, workflowId, versionId, author: owner, ...review });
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
	test('unpublishes the workflow when its live version has no approved review', async () => {
		const { workflow, liveVersionId } = await createPublishedWorkflow(owner);
		await requireProjectApproval();

		const response = await moveWorkflow(ownerAgent, workflow.id, {
			destinationProjectId: teamProject.id,
		}).expect(200);

		expect(response.body.data).toEqual({ reviewRequired: true });
		expect(await ownerProjectIdOf(workflow.id)).toBe(teamProject.id);
		expect(await publishedVersionOf(workflow.id)).toBeNull();
		expect(
			await Container.get(WorkflowPublicationOutboxRepository).findInFlightByWorkflowId(
				workflow.id,
			),
		).toBeNull();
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

	test.each([
		[
			'the destination',
			async () => {
				const published = await createPublishedWorkflow(owner);
				await reviewInProject(teamProject, published.workflow.id, published.liveVersionId);
				return published;
			},
		],
		[
			'the source project',
			async () => {
				const sourceProject = await createTeamProject('Source project', owner);
				const published = await createPublishedWorkflow(sourceProject);
				await reviewInProject(sourceProject, published.workflow.id, published.liveVersionId);
				return published;
			},
		],
	])(
		'keeps the workflow published when its live version has an approved review in %s',
		async (_case, arrange) => {
			const { workflow, liveVersionId } = await arrange();
			await requireProjectApproval();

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
		},
	);

	test.each([
		[
			'only its draft has an approved review',
			async () => {
				const { workflow, draftVersionId } = await createPublishedWorkflow(member);
				await reviewInProject(teamProject, workflow.id, draftVersionId);
				return workflow.id;
			},
		],
		[
			'its live version has a closed review with requested changes',
			async () => {
				const { workflow, liveVersionId } = await createPublishedWorkflow(member);
				await reviewInProject(teamProject, workflow.id, liveVersionId, {
					state: 'closed',
					decision: 'changes_requested',
				});
				return workflow.id;
			},
		],
		[
			'its live version has an open review',
			async () => {
				const { workflow, liveVersionId } = await createPublishedWorkflow(member);
				await reviewInProject(teamProject, workflow.id, liveVersionId, {
					state: 'open',
					decision: 'pending',
				});
				return workflow.id;
			},
		],
	])('unpublishes the workflow a project editor moves when %s', async (_case, arrange) => {
		const workflowId = await arrange();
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

	test('asks the publication service to remove the triggers when it is on', async () => {
		const { workflow, liveVersionId } = await createPublishedWorkflow(owner);
		await requireProjectApproval();
		workflowsConfig.useWorkflowPublicationService = true;
		// The test drives no outbox consumer, so the record stays pending.
		vi.spyOn(Container.get(WorkflowPublicationNotifier), 'requestDrain').mockImplementation(
			() => {},
		);

		try {
			await moveWorkflow(ownerAgent, workflow.id, {
				destinationProjectId: teamProject.id,
			}).expect(200);
		} finally {
			workflowsConfig.useWorkflowPublicationService = false;
		}

		expect(
			await Container.get(WorkflowPublicationOutboxRepository).findInFlightByWorkflowId(
				workflow.id,
			),
		).toMatchObject({ publishedVersionId: liveVersionId, reason: 'publish' });
		expect(await publishedVersionOf(workflow.id)).toBeNull();
	});
});

describe('moving a folder into a project that requires reviews', () => {
	test('previews and unpublishes only the published workflows without an approved review', async () => {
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
		await reviewInProject(teamProject, approved.workflow.id, approved.liveVersionId);
		await createWorkflow({ name: 'Draft only', parentFolder: folder }, owner);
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
		expect(await deactivationRecordsOf(unapproved.workflow.id)).toEqual([
			expect.objectContaining({ versionId: unapproved.liveVersionId, userId: owner.id }),
		]);
		expect(deactivatedEvents).toEqual([
			expect.objectContaining({
				workflowId: unapproved.workflow.id,
				deactivatedVersionId: unapproved.liveVersionId,
				reason: 'review-required',
				projectId: teamProject.id,
			}),
		]);
	});
});

describe('previewing a workflow move into a project that requires reviews', () => {
	test.each([
		['says the move unpublishes', 'no version has an approved review', 'none', true],
		['says the move unpublishes', 'only the draft has an approved review', 'draft', true],
		['says nothing about a review', 'the live version has an approved review', 'live', false],
	] as const)('%s when %s', async (_outcome, _case, approved, unpublishes) => {
		const { workflow, liveVersionId, draftVersionId } = await createPublishedWorkflow(owner);
		await requireProjectApproval();
		if (approved === 'draft') await reviewInProject(teamProject, workflow.id, draftVersionId);
		if (approved === 'live') await reviewInProject(teamProject, workflow.id, liveVersionId);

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

describe('previewing a move that both a policy and a missing review unpublish', () => {
	const policyReason = [expect.objectContaining({ checkId: PUBLISH_CHECK_ID })];

	beforeEach(async () => {
		await requireProjectApproval();
		publishRefusingProjectIds.add(teamProject.id);
	});

	test('shows only the policy reason for a workflow', async () => {
		const { workflow } = await createPublishedWorkflow(owner);

		const preview = await ownerAgent
			.get(`/workflows/${workflow.id}/transfer-preview`)
			.query({ destinationProjectId: teamProject.id })
			.expect(200);

		expect(preview.body.data).toEqual({
			restricted: [],
			unpublishReasons: policyReason,
			checkFailed: false,
		});
	});

	test('shows only the policy reason for a workflow in a folder', async () => {
		const folder = await createFolder(ownerProject);
		const { workflow } = await createPublishedWorkflow(ownerProject, {
			name: 'Both',
			parentFolder: folder,
		});

		const preview = await ownerAgent
			.get(`/projects/${ownerProject.id}/folders/${folder.id}/transfer-preview`)
			.query({ destinationProjectId: teamProject.id })
			.expect(200);

		expect(preview.body.data.workflowsToUnpublish).toEqual([{ id: workflow.id, name: 'Both' }]);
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
					published: [{ workflowId: workflow.id, versionId: otherVersionId }],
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
					published: [first, second].map(({ workflow, liveVersionId }) => ({
						workflowId: workflow.id,
						versionId: liveVersionId,
					})),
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
		const { published, move, status } = await arrange();

		const response = await move();

		expect(response.status).toBe(status);
		for (const { workflowId, versionId } of published) {
			expect(await ownerProjectIdOf(workflowId)).toBe(ownerProject.id);
			expect(await publishedVersionOf(workflowId)).toBe(versionId);
			expect(await deactivationRecordsOf(workflowId)).toEqual([]);
			expect(activeWorkflowManager.add).toHaveBeenCalledWith(workflowId, 'update');
		}
		expect(deactivatedEvents).toEqual([]);
	});
});
