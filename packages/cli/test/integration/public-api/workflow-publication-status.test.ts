import {
	createActiveWorkflow,
	createWorkflowWithHistory,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import type { Person } from '@n8n/db';
import {
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationReason,
	WorkflowPublicationTriggerStatusRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { nanoid } from 'nanoid';

import { Telemetry } from '@/telemetry';

import { createMemberWithApiKey, createOwnerWithApiKey } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

mockInstance(Telemetry);

const testServer = utils.setupTestServer({ endpointGroups: ['publicApi'] });

const FAILURE_MESSAGE = 'Could not register the schedule';

let owner: Person;
let member: Person;
let ownerAgent: SuperAgentTest;
let memberAgent: SuperAgentTest;
let outboxRepository: WorkflowPublicationOutboxRepository;
let triggerStatusRepository: WorkflowPublicationTriggerStatusRepository;

// The endpoint is gated behind the publication service flag; enable it for the suite.
let originalUseWorkflowPublicationService: boolean;
beforeAll(async () => {
	const workflowsConfig = Container.get(WorkflowsConfig);
	originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;
	workflowsConfig.useWorkflowPublicationService = true;

	owner = await createOwnerWithApiKey();
	member = await createMemberWithApiKey();
	ownerAgent = testServer.publicApiAgentFor(owner);
	memberAgent = testServer.publicApiAgentFor(member);

	outboxRepository = Container.get(WorkflowPublicationOutboxRepository);
	triggerStatusRepository = Container.get(WorkflowPublicationTriggerStatusRepository);
});
afterAll(() => {
	Container.get(WorkflowsConfig).useWorkflowPublicationService =
		originalUseWorkflowPublicationService;
});

beforeEach(async () => {
	await testDb.truncate([
		'WorkflowPublicationTriggerStatus',
		'WorkflowPublicationOutbox',
		'WorkflowPublicationRetryState',
		'WorkflowPublishedVersion',
		'SharedWorkflow',
		// WorkflowEntity.activeVersionId references WorkflowHistory, so the entity goes first.
		'WorkflowEntity',
		'WorkflowPublishHistory',
		'WorkflowHistory',
	]);
});

/** Store trigger rows for one version, as the publication consumer does after activation. */
async function seedTriggerStatuses(
	workflowId: string,
	versionId: string,
	rows: Array<{ nodeId: string; status: 'activated' | 'failed'; errorMessage: string | null }>,
) {
	await triggerStatusRepository.replaceForWorkflow(
		workflowId,
		rows.map((row) => ({ ...row, versionId, triggerKind: 'persisted' as const })),
	);
}

/** Record a publish request that ended in failure, without any trigger rows. */
async function seedFailedPublicationRequest(
	workflowId: string,
	versionId: string,
	errorMessage: string,
) {
	await outboxRepository.enqueue(workflowId, versionId, WorkflowPublicationReason.Publish);
	const record = await outboxRepository.claimNextPendingRecord();
	if (!record) throw new Error('No pending publication request to fail');

	await outboxRepository.markFailed(record.id, errorMessage);
}

describe('GET /workflows/:workflowId/publication-status', () => {
	test('reports a failed publication that the API key can see, and keeps the workflow active', async () => {
		const workflow = await createActiveWorkflow({}, owner);
		await seedTriggerStatuses(workflow.id, workflow.versionId, [
			{ nodeId: 'schedule-trigger', status: 'failed', errorMessage: FAILURE_MESSAGE },
		]);

		const response = await ownerAgent.get(`/workflows/${workflow.id}/publication-status`);
		const workflowResponse = await ownerAgent.get(`/workflows/${workflow.id}`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toStrictEqual({
			status: 'failed',
			versionId: workflow.versionId,
			liveVersionId: null,
			pendingVersionId: null,
			errorMessage: FAILURE_MESSAGE,
			triggers: [{ nodeId: 'schedule-trigger', status: 'failed', errorMessage: FAILURE_MESSAGE }],
		});
		// A failed publication stays recoverable, so the workflow still reports itself as active.
		expect(workflowResponse.body.active).toBe(true);
	});

	test('reports a failed publication that has no trigger rows', async () => {
		const workflow = await createActiveWorkflow({}, owner);
		await seedFailedPublicationRequest(workflow.id, workflow.versionId, FAILURE_MESSAGE);

		const response = await ownerAgent.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toStrictEqual({
			status: 'failed',
			versionId: workflow.versionId,
			liveVersionId: null,
			pendingVersionId: null,
			errorMessage: FAILURE_MESSAGE,
			triggers: [],
		});
	});

	test('reports in_progress with the pending version while a publication runs', async () => {
		const workflow = await createWorkflowWithHistory({}, owner);
		await outboxRepository.enqueue(
			workflow.id,
			workflow.versionId,
			WorkflowPublicationReason.Publish,
		);

		const response = await ownerAgent.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toStrictEqual({
			status: 'in_progress',
			versionId: workflow.versionId,
			liveVersionId: null,
			pendingVersionId: workflow.versionId,
			errorMessage: null,
			triggers: [],
		});
	});

	test('reports partial when some triggers are active and others failed', async () => {
		const workflow = await createActiveWorkflow({}, owner);
		await seedTriggerStatuses(workflow.id, workflow.versionId, [
			{ nodeId: 'webhook-trigger', status: 'activated', errorMessage: null },
			{ nodeId: 'schedule-trigger', status: 'failed', errorMessage: FAILURE_MESSAGE },
		]);

		const response = await ownerAgent.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toStrictEqual({
			status: 'partial',
			versionId: workflow.versionId,
			liveVersionId: workflow.versionId,
			pendingVersionId: null,
			errorMessage: FAILURE_MESSAGE,
			triggers: expect.arrayContaining([
				{ nodeId: 'webhook-trigger', status: 'activated', errorMessage: null },
				{ nodeId: 'schedule-trigger', status: 'failed', errorMessage: FAILURE_MESSAGE },
			]),
		});
		expect(response.body.triggers).toHaveLength(2);
	});

	test('reports not_published for a workflow that was never published', async () => {
		const workflow = await createWorkflowWithHistory({}, owner);

		const response = await ownerAgent.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(200);
		expect(response.body).toStrictEqual({
			status: 'not_published',
			versionId: null,
			liveVersionId: null,
			errorMessage: null,
			pendingVersionId: null,
			triggers: [],
		});
	});

	test('returns 403 when the member cannot access the workflow', async () => {
		const workflow = await createWorkflowWithHistory({}, owner);

		const response = await memberAgent.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(403);
	});

	test('returns 403 when the API key lacks the workflow:read scope', async () => {
		const scopedMember = await createMemberWithApiKey({ scopes: ['workflow:list'] });
		const workflow = await createWorkflowWithHistory({}, scopedMember);
		const scopedAgent = testServer.publicApiAgentFor(scopedMember);

		const response = await scopedAgent.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(403);
	});

	test('returns 404 for a workflow that does not exist', async () => {
		const response = await ownerAgent.get(`/workflows/${nanoid()}/publication-status`);

		expect(response.statusCode).toBe(404);
	});

	test('returns 404 when the publication service is disabled', async () => {
		const workflow = await createWorkflowWithHistory({}, owner);
		const workflowsConfig = Container.get(WorkflowsConfig);
		workflowsConfig.useWorkflowPublicationService = false;

		try {
			const response = await ownerAgent.get(`/workflows/${workflow.id}/publication-status`);

			expect(response.statusCode).toBe(404);
		} finally {
			workflowsConfig.useWorkflowPublicationService = true;
		}
	});

	test('names the failed triggers in the error message when the request record is gone', async () => {
		const namedNode = (id: string, name: string) => ({
			id,
			name,
			type: 'n8n-nodes-base.noOp',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		});
		const workflow = await createActiveWorkflow(
			{
				nodes: [namedNode('node-a', 'Morning Schedule'), namedNode('node-b', 'Evening Schedule')],
			},
			owner,
		);
		await seedTriggerStatuses(workflow.id, workflow.versionId, [
			{ nodeId: 'node-a', status: 'failed', errorMessage: FAILURE_MESSAGE },
			{ nodeId: 'node-b', status: 'failed', errorMessage: FAILURE_MESSAGE },
		]);

		const response = await ownerAgent.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(200);
		expect(response.body.errorMessage).toContain('Morning Schedule');
		expect(response.body.errorMessage).toContain('Evening Schedule');
	});

	test('returns 401 without an API key', async () => {
		const workflow = await createWorkflowWithHistory({}, owner);

		const response = await testServer
			.publicApiAgentWithoutApiKey()
			.get(`/workflows/${workflow.id}/publication-status`);

		expect(response.statusCode).toBe(401);
	});
});
