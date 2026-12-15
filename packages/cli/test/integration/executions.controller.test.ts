import {
	createTeamProject,
	linkUserToProject,
	createWorkflow,
	shareWorkflowWithUsers,
	testDb,
	mockInstance,
} from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { ExecutionSnapshot, ExecutionProgressSnapshot, StepDetail } from '@n8n/engine';
import { parse, stringify } from 'flatted';
import type { INode, IRun } from 'n8n-workflow';
import { MANUAL_TRIGGER_NODE_TYPE } from 'n8n-workflow';

import { ActiveExecutions } from '@/active-executions';
import { ConcurrencyControlService } from '@/concurrency/concurrency-control.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { WaitTracker } from '@/wait-tracker';
import { WorkflowRunner } from '@/workflow-runner';

import {
	createExecution,
	createSuccessfulExecution,
	createAnnotationTags,
	createWaitingExecution,
	getAllExecutions,
} from './shared/db/executions';
import { createCustomRoleWithScopeSlugs } from './shared/db/roles';
import { createMember, createOwner } from './shared/db/users';
import { setupTestServer } from './shared/utils';

mockInstance(WaitTracker);
mockInstance(ConcurrencyControlService, {
	// @ts-expect-error Private property
	isEnabled: false,
});

const testServer = setupTestServer({ endpointGroups: ['executions'] });

let owner: User;
let member: User;

const dataPlaneMocks = {
	startExecution: vi.fn(),
	getExecution: vi.fn(),
	getExecutionProgress: vi.fn(),
};

/** The host metadata the data plane holds, by execution id. */
const hostMetadata = new Map<string, Map<string, string[]>>();

const replaceHostMetadata = vi.fn(async (id: string, values: Record<string, string[]>) => {
	const current = hostMetadata.get(id) ?? new Map<string, string[]>();
	for (const [key, list] of Object.entries(values)) current.set(key, list);
	hostMetadata.set(id, current);
	return [...current].flatMap(([key, list]) =>
		list.map((value) => ({ executionId: id, key, value })),
	);
});

const findHostMetadata = vi.fn(async (ids: string[]) =>
	ids.flatMap((id) =>
		[...(hostMetadata.get(id) ?? [])].flatMap(([key, list]) =>
			list.map((value) => ({ executionId: id, key, value })),
		),
	),
);

beforeAll(() => {
	Container.get(EngineDataPlaneProxyService).registerProvider({
		startExecution: dataPlaneMocks.startExecution,
		getExecution: dataPlaneMocks.getExecution,
		getExecutionProgress: dataPlaneMocks.getExecutionProgress,
		searchExecutions: vi.fn().mockResolvedValue({ items: [], nextCursor: null, total: 0 }),
		findLatestExecution: vi.fn(),
		cancelExecution: vi.fn(),
		locateResume: vi.fn(),
		resolveStep: vi.fn(),
		readApprovalCallback: vi.fn(),
		replaceHostMetadata,
		findHostMetadata,
		deleteHostMetadataValue: vi.fn(),
		countHostMetadataValues: vi.fn().mockResolvedValue([]),
	});
});

const saveExecution = async ({ belongingTo }: { belongingTo: User }) => {
	const workflow = await createWorkflow({}, belongingTo);
	return await createSuccessfulExecution(workflow);
};

const saveWaitingExecution = async ({ belongingTo }: { belongingTo: User }) => {
	const workflow = await createWorkflow({}, belongingTo);
	return await createWaitingExecution(workflow);
};

beforeEach(async () => {
	await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow']);
	dataPlaneMocks.getExecution.mockReset();
	dataPlaneMocks.getExecutionProgress.mockReset();
	hostMetadata.clear();
	replaceHostMetadata.mockClear();
	testServer.license.reset();
	owner = await createOwner();
	member = await createMember();
});

describe('GET /executions', () => {
	test('returns executions of workflows shared with the user regardless of sharing license', async () => {
		const workflow = await createWorkflow({}, owner);
		await shareWorkflowWithUsers(workflow, [member]);
		await createSuccessfulExecution(workflow);

		const responseWithoutLicense = await testServer
			.authAgentFor(member)
			.get('/executions')
			.expect(200);
		expect(responseWithoutLicense.body.data.count).toBe(1);

		testServer.license.enable('feat:sharing');

		const responseWithLicense = await testServer
			.authAgentFor(member)
			.get('/executions')
			.expect(200);
		expect(responseWithLicense.body.data.count).toBe(1);
	});

	test('project admins can list executions of project workflows without the sharing license', async () => {
		const teamProject = await createTeamProject();
		await linkUserToProject(member, teamProject, 'project:admin');

		const workflow = await createWorkflow({}, teamProject);
		await createSuccessfulExecution(workflow);

		const response = await testServer.authAgentFor(member).get('/executions').expect(200);

		expect(response.body.data.count).toBe(1);
	});

	test('project viewers can list executions of project workflows', async () => {
		const teamProject = await createTeamProject();
		await linkUserToProject(member, teamProject, 'project:viewer');

		const workflow = await createWorkflow({}, teamProject);
		await createSuccessfulExecution(workflow);

		const response = await testServer.authAgentFor(member).get('/executions').expect(200);

		expect(response.body.data.count).toBe(1);
	});

	test('a custom project role without execution:read cannot list executions of project workflows', async () => {
		const teamProject = await createTeamProject();
		const role = await createCustomRoleWithScopeSlugs(['workflow:read', 'workflow:list'], {
			roleType: 'project',
		});
		await linkUserToProject(member, teamProject, role.slug);

		const workflow = await createWorkflow({}, teamProject);
		await createSuccessfulExecution(workflow);

		const response = await testServer.authAgentFor(member).get('/executions').expect(200);

		expect(response.body.data.count).toBe(0);
	});

	test('should return a scopes array for each execution', async () => {
		testServer.license.enable('feat:sharing');
		const workflow = await createWorkflow({}, owner);
		await shareWorkflowWithUsers(workflow, [member]);
		await createSuccessfulExecution(workflow);

		const response = await testServer.authAgentFor(member).get('/executions').expect(200);
		expect(response.body.data.results[0].scopes).toContain('workflow:execute');
	});

	describe('paging without a status filter', () => {
		/** 2 running plus `completed` successful executions, newest id last. */
		const seed = async (completed: number) => {
			const workflow = await createWorkflow({}, owner);
			await createExecution({ status: 'running', stoppedAt: undefined }, workflow);
			await createExecution({ status: 'running', stoppedAt: undefined }, workflow);
			for (let i = 0; i < completed; i++) {
				await createExecution({ status: 'success' }, workflow);
			}
		};

		test('reports the current block once and counts only completed rows', async () => {
			await seed(5);

			const response = await testServer
				.authAgentFor(owner)
				.get('/executions')
				.query({ limit: 2 })
				.expect(200);

			const { results, count, nextCursor } = response.body.data;
			expect(results.filter((r: { status: string }) => r.status === 'running')).toHaveLength(2);
			// The count excludes the current block, so paging is over completed rows only.
			expect(count).toBe(5);
			expect(nextCursor).not.toBeNull();
		});

		test('keeps running executions out of later pages', async () => {
			await seed(5);

			const first = await testServer
				.authAgentFor(owner)
				.get('/executions')
				.query({ limit: 2 })
				.expect(200);

			const second = await testServer
				.authAgentFor(owner)
				.get('/executions')
				.query({ limit: 2, cursor: first.body.data.nextCursor })
				.expect(200);

			expect(second.body.data.results).toHaveLength(2);
			expect(second.body.data.results.map((r: { status: string }) => r.status)).toEqual([
				'success',
				'success',
			]);
			expect(second.body.data.count).toBe(5);
		});

		test('walks every completed row exactly once', async () => {
			await seed(5);

			const seen: string[] = [];
			let cursor: string | null = null;
			// 5 rows at 2 per page needs 3 requests. A cursor that fails to advance
			// would page forever, so cap the walk and assert on the cap.
			let requests = 0;

			do {
				const response = await testServer
					.authAgentFor(owner)
					.get('/executions')
					.query({ limit: 2, ...(cursor ? { cursor } : {}) })
					.expect(200);

				const data = response.body.data as {
					results: Array<{ id: string; status: string }>;
					nextCursor: string | null;
				};
				seen.push(...data.results.filter((r) => r.status === 'success').map((r) => r.id));
				cursor = data.nextCursor;
			} while (cursor && ++requests < 5);

			expect(requests).toBeLessThan(4);
			expect(seen).toHaveLength(5);
			expect(new Set(seen).size).toBe(5);
		});
	});
});

describe('GET /executions/:id', () => {
	test('project viewers can view executions for workflows in the project', async () => {
		const teamProject = await createTeamProject();
		await linkUserToProject(member, teamProject, 'project:viewer');

		const workflow = await createWorkflow({}, teamProject);
		const execution = await createSuccessfulExecution(workflow);

		const response = await testServer.authAgentFor(member).get(`/executions/${execution.id}`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toBeDefined();
	});

	describe('push session fields', () => {
		const PUSH_REF = 'push-ref-of-the-owner';
		const PUSH_REF_USER_ID = 'user-id-of-the-owner';

		const createWaitingExecutionForViewer = async () => {
			const teamProject = await createTeamProject();
			await linkUserToProject(member, teamProject, 'project:viewer');
			const workflow = await createWorkflow({}, teamProject);
			return await createExecution(
				{
					finished: false,
					status: 'waiting',
					waitTill: new Date(),
					data: stringify({
						pushRef: PUSH_REF,
						pushRefUserId: PUSH_REF_USER_ID,
						resultData: { runData: {} },
					}),
				},
				workflow,
			);
		};

		test('keeps the stored push session fields after a read', async () => {
			const execution = await createWaitingExecutionForViewer();

			await testServer.authAgentFor(member).get(`/executions/${execution.id}`).expect(200);

			const stored = await Container.get(ExecutionPersistence).findSingleExecution(execution.id, {
				includeData: true,
				unflattenData: true,
			});
			expect(stored?.data.pushRef).toBe(PUSH_REF);
			expect(stored?.data.pushRefUserId).toBe(PUSH_REF_USER_ID);
		});

		test('hides the push session fields from a project viewer', async () => {
			const execution = await createWaitingExecutionForViewer();

			const response = await testServer
				.authAgentFor(member)
				.get(`/executions/${execution.id}`)
				.expect(200);

			const data = parse(response.body.data.data);
			expect(data).not.toHaveProperty('pushRef');
			expect(data).not.toHaveProperty('pushRefUserId');
		});
	});

	describe('run identity', () => {
		const RUN_IDENTITY = 'encrypted-run-identity';

		const createRunWithIdentity = async () => {
			const teamProject = await createTeamProject();
			await linkUserToProject(member, teamProject, 'project:viewer');
			const workflow = await createWorkflow({}, teamProject);
			return await createExecution(
				{
					data: stringify({
						resultData: { runData: {} },
						executionData: {
							contextData: {},
							nodeExecutionStack: [],
							metadata: {},
							waitingExecution: {},
							waitingExecutionSource: null,
							runtimeData: {
								version: 1,
								establishedAt: 1,
								source: 'manual',
								credentials: RUN_IDENTITY,
							},
						},
					}),
				},
				workflow,
			);
		};

		test('does not return the run identity of a run without redaction', async () => {
			const execution = await createRunWithIdentity();

			const response = await testServer
				.authAgentFor(member)
				.get(`/executions/${execution.id}`)
				.expect(200);

			const runtimeData = parse(response.body.data.data).executionData.runtimeData;
			expect(runtimeData).not.toHaveProperty('credentials');
			expect(runtimeData.source).toBe('manual');
		});

		test('keeps the stored run identity after a read', async () => {
			const execution = await createRunWithIdentity();

			await testServer.authAgentFor(member).get(`/executions/${execution.id}`).expect(200);

			const stored = await Container.get(ExecutionPersistence).findSingleExecution(execution.id, {
				includeData: true,
				unflattenData: true,
			});
			expect(stored?.data.executionData?.runtimeData?.credentials).toBe(RUN_IDENTITY);
		});
	});

	test('project admins can view executions for workflows in the project without the sharing license', async () => {
		const teamProject = await createTeamProject();
		await linkUserToProject(member, teamProject, 'project:admin');

		const workflow = await createWorkflow({}, teamProject);
		const execution = await createSuccessfulExecution(workflow);

		const response = await testServer.authAgentFor(member).get(`/executions/${execution.id}`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toBeDefined();
	});

	test('returns executions of workflows shared with the user without the sharing license', async () => {
		const workflow = await createWorkflow({}, owner);
		await shareWorkflowWithUsers(workflow, [member]);
		const execution = await createSuccessfulExecution(workflow);

		const response = await testServer
			.authAgentFor(member)
			.get(`/executions/${execution.id}`)
			.expect(200);

		expect(response.body.data.id).toBe(execution.id);
	});

	test('rejects an id that is neither a positive integer nor a uuid', async () => {
		await testServer.authAgentFor(owner).get('/executions/not-an-id').expect(400);
	});

	describe('engine v2 executions', () => {
		const V2_EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';
		const { getExecution, getExecutionProgress } = dataPlaneMocks;

		/** The workflow as the data plane stored it when the run started. */
		const ranWorkflow = (workflowId: string) => ({
			id: workflowId,
			name: 'As it ran',
			nodes: [{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' }],
			connections: {},
			settings: {},
			nodeGroups: [],
		});

		const snapshot = (workflowId: string, steps?: StepDetail[]): ExecutionSnapshot => ({
			id: V2_EXECUTION_ID,
			workflowId,
			status: 'completed',
			mode: 'manual',
			hostMode: 'manual',
			graph: {
				nodes: [{ id: 'trigger-id', name: 'Trigger', type: 'trigger' }],
				edges: [],
				seeded: [],
			},
			workflow: ranWorkflow(workflowId),
			parent: null,
			errorSource: null,
			createdAt: '2026-08-25T10:00:00.000Z',
			updatedAt: '2026-08-25T10:00:05.000Z',
			finishedAt: '2026-08-25T10:00:05.000Z',
			steps,
		});

		test('serves a uuid id from the data plane', async () => {
			const workflow = await createWorkflow({}, owner);
			getExecution.mockResolvedValue(snapshot(workflow.id));

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${V2_EXECUTION_ID}`)
				.expect(200);

			expect(getExecution).toHaveBeenCalledWith(V2_EXECUTION_ID, { includeSteps: true });
			expect(response.body.data).toMatchObject({
				id: V2_EXECUTION_ID,
				workflowId: workflow.id,
				status: 'success',
				mode: 'manual',
				finished: true,
			});
			// Redaction reads the policy off the workflow.
			expect(response.body.data.workflowData.id).toBe(workflow.id);
		});

		test('reports the workflow that ran after the live one is edited', async () => {
			const liveNode = (name: string): INode => ({
				id: 'trigger-id',
				name,
				type: MANUAL_TRIGGER_NODE_TYPE,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			});
			const workflow = await createWorkflow({ nodes: [liveNode('Trigger')] }, owner);
			getExecution.mockResolvedValue(snapshot(workflow.id));

			// Rename the workflow and its node, the way a user would after the run.
			await Container.get(WorkflowRepository).update(workflow.id, {
				name: 'Renamed since',
				nodes: [liveNode('Renamed Trigger')],
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${V2_EXECUTION_ID}`)
				.expect(200);

			expect(response.body.data.workflowData.name).toBe('As it ran');
			expect(response.body.data.workflowData.nodes).toEqual([
				{ name: 'Trigger', type: MANUAL_TRIGGER_NODE_TYPE },
			]);
		});

		test('serves the step outputs as v1 run data', async () => {
			const workflow = await createWorkflow({}, owner);
			getExecution.mockResolvedValue(
				snapshot(workflow.id, [
					{
						id: 'step-1',
						nodeId: 'trigger-id',
						iteration: 0,
						status: 'completed',
						outputs: [[{ json: { hello: 'world' } }]],
						outputSources: null,
						error: null,
						createdAt: '2026-08-25T10:00:00.000Z',
						updatedAt: '2026-08-25T10:00:00.250Z',
					},
				]),
			);

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${V2_EXECUTION_ID}`)
				.expect(200);

			// `data` goes out flatted, the same as a v1 execution's.
			const data = parse(response.body.data.data);
			expect(data.resultData.runData.Trigger[0]).toMatchObject({
				executionStatus: 'success',
				executionTime: 250,
				data: { main: [[{ json: { hello: 'world' } }]] },
			});
			expect(data.resultData.lastNodeExecuted).toBe('Trigger');
		});

		test('does not serve an execution whose workflow the caller cannot read', async () => {
			const workflow = await createWorkflow({}, owner);
			// Give the member a workflow, so the request reaches the reader.
			await createWorkflow({}, member);
			getExecution.mockResolvedValue(snapshot(workflow.id));

			const response = await testServer
				.authAgentFor(member)
				.get(`/executions/${V2_EXECUTION_ID}`)
				.expect(200);

			expect(response.body.data).toBeUndefined();
		});

		test('reports a uuid the data plane does not know the way a missing v1 id is reported', async () => {
			await createWorkflow({}, owner);
			getExecution.mockResolvedValue(undefined);

			const v2 = await testServer
				.authAgentFor(owner)
				.get(`/executions/${V2_EXECUTION_ID}`)
				.expect(200);
			const v1 = await testServer.authAgentFor(owner).get('/executions/999999').expect(200);

			expect(getExecution).toHaveBeenCalledWith(V2_EXECUTION_ID, { includeSteps: true });
			// The id was understood; there is just nothing behind it.
			expect(v2.body).toEqual(v1.body);
		});

		describe('GET /executions/:id/progress', () => {
			const progressSnapshot = (workflowId: string): ExecutionProgressSnapshot => ({
				id: V2_EXECUTION_ID,
				workflowId,
				status: 'running',
				createdAt: '2026-08-25T10:00:00.000Z',
				finishedAt: null,
				steps: [
					{
						id: 'step-1',
						nodeId: 'trigger-id',
						iteration: 0,
						status: 'completed',
						createdAt: '2026-08-25T10:00:00.000Z',
						updatedAt: '2026-08-25T10:00:00.250Z',
					},
					{
						id: 'step-2',
						nodeId: 'http-id',
						iteration: 0,
						status: 'running',
						createdAt: '2026-08-25T10:00:01.000Z',
						updatedAt: '2026-08-25T10:00:01.000Z',
					},
				],
				subExecutions: [],
			});

			test('serves the status of each run by node id, with no data', async () => {
				const workflow = await createWorkflow({}, owner);
				getExecutionProgress.mockResolvedValue(progressSnapshot(workflow.id));

				const response = await testServer
					.authAgentFor(owner)
					.get(`/executions/${V2_EXECUTION_ID}/progress`)
					.expect(200);

				expect(getExecutionProgress).toHaveBeenCalledWith(V2_EXECUTION_ID);
				expect(response.body.data).toEqual({
					id: V2_EXECUTION_ID,
					workflowId: workflow.id,
					status: 'running',
					runsByNodeId: {
						'trigger-id': [
							{
								startTime: 1787652000000,
								executionTime: 250,
								executionIndex: 0,
								source: [],
								executionStatus: 'success',
							},
						],
						'http-id': [
							{
								startTime: 1787652001000,
								executionTime: 0,
								executionIndex: 1,
								source: [],
								executionStatus: 'running',
							},
						],
					},
				});
			});

			test('answers the same for an execution the caller cannot read and for one that does not exist', async () => {
				const workflow = await createWorkflow({}, owner);
				// Give the member a workflow, so the request reaches the reader.
				await createWorkflow({}, member);
				const agent = testServer.authAgentFor(member);

				getExecutionProgress.mockResolvedValue(progressSnapshot(workflow.id));
				const inaccessible = await agent.get(`/executions/${V2_EXECUTION_ID}/progress`).expect(404);
				getExecutionProgress.mockResolvedValue(undefined);
				const missing = await agent.get(`/executions/${V2_EXECUTION_ID}/progress`).expect(404);

				expect(inaccessible.body).toEqual(missing.body);
			});

			test('reports the progress of an engine v1 execution as not implemented', async () => {
				await createWorkflow({}, owner);

				await testServer.authAgentFor(owner).get('/executions/123/progress').expect(501);

				expect(getExecutionProgress).not.toHaveBeenCalled();
			});

			test('rejects an execution id that is neither a positive integer nor a uuid', async () => {
				await testServer.authAgentFor(owner).get('/executions/test/progress').expect(400);

				expect(getExecutionProgress).not.toHaveBeenCalled();
			});
		});
	});
});

describe('PATCH /executions/:id', () => {
	test('rejects an id that is neither a positive integer nor a uuid', async () => {
		await testServer
			.authAgentFor(owner)
			.patch('/executions/not-an-id')
			.send({ vote: 'up' })
			.expect(400);
	});

	test('reports an engine v2 execution as not found when absent from the data plane', async () => {
		await createWorkflow({}, owner);
		dataPlaneMocks.getExecution.mockResolvedValue(undefined);

		await testServer
			.authAgentFor(owner)
			.patch('/executions/01a038ae-c4a8-7799-8a3e-e3c2ca055cfa')
			.send({ vote: 'up' })
			.expect(404);
	});

	describe('engine v2 execution', () => {
		const v2ExecutionId = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';

		const snapshot = (workflowId: string, workflowName: string): ExecutionSnapshot => ({
			id: v2ExecutionId,
			workflowId,
			status: 'completed',
			mode: 'manual',
			hostMode: 'manual',
			graph: { nodes: [], edges: [], seeded: [] },
			workflow: {
				id: workflowId,
				name: workflowName,
				nodes: [],
				connections: {},
				settings: {},
				nodeGroups: [],
			},
			parent: null,
			errorSource: null,
			createdAt: '2026-08-25T10:00:00.000Z',
			updatedAt: '2026-08-25T10:00:05.000Z',
			finishedAt: '2026-08-25T10:00:05.000Z',
		});

		test('stores the vote and the tags in the data plane, and reads them back', async () => {
			const workflow = await createWorkflow({}, owner);
			const [tag] = await createAnnotationTags(['reviewed']);
			dataPlaneMocks.getExecution.mockResolvedValue(snapshot(workflow.id, workflow.name));

			await testServer
				.authAgentFor(owner)
				.patch(`/executions/${v2ExecutionId}`)
				.send({ vote: 'up', tags: [tag.id] })
				.expect(200);

			expect(replaceHostMetadata).toHaveBeenCalledWith(v2ExecutionId, {
				vote: ['up'],
				tag: [tag.id],
			});
			const getResponse = await testServer
				.authAgentFor(owner)
				.get(`/executions/${v2ExecutionId}`)
				.expect(200);
			expect(getResponse.body.data.annotation).toEqual({
				vote: 'up',
				tags: [{ id: tag.id, name: 'reviewed' }],
			});
		});

		test('keeps the tags when only the vote changes, and clears the vote with null', async () => {
			const workflow = await createWorkflow({}, owner);
			const [tag] = await createAnnotationTags(['kept']);
			dataPlaneMocks.getExecution.mockResolvedValue(snapshot(workflow.id, workflow.name));
			const patch = async (body: object) =>
				await testServer
					.authAgentFor(owner)
					.patch(`/executions/${v2ExecutionId}`)
					.send(body)
					.expect(200);

			await patch({ vote: 'up', tags: [tag.id] });
			const response = await patch({ vote: null });

			expect(replaceHostMetadata).toHaveBeenLastCalledWith(v2ExecutionId, { vote: [] });
			expect(response.body.data.annotation).toEqual({
				vote: null,
				tags: [{ id: tag.id, name: 'kept' }],
			});
		});

		test('refuses a tag that does not exist, and writes nothing', async () => {
			const workflow = await createWorkflow({}, owner);
			dataPlaneMocks.getExecution.mockResolvedValue(snapshot(workflow.id, workflow.name));

			await testServer
				.authAgentFor(owner)
				.patch(`/executions/${v2ExecutionId}`)
				.send({ tags: ['no-such-tag'] })
				.expect(404);

			expect(replaceHostMetadata).not.toHaveBeenCalled();
		});

		test('does not annotate an execution of a workflow the user cannot read', async () => {
			const workflow = await createWorkflow({}, owner);
			dataPlaneMocks.getExecution.mockResolvedValue(snapshot(workflow.id, workflow.name));

			await testServer
				.authAgentFor(member)
				.patch(`/executions/${v2ExecutionId}`)
				.send({ vote: 'up' })
				.expect(404);

			expect(replaceHostMetadata).not.toHaveBeenCalled();
		});
	});

	test('reports an engine v2 execution as not found when no workflow is accessible', async () => {
		await testServer
			.authAgentFor(member)
			.patch('/executions/01a038ae-c4a8-7799-8a3e-e3c2ca055cfa')
			.send({ vote: 'up' })
			.expect(404);
	});
});

describe('POST /executions/delete', () => {
	test('should hard-delete an execution', async () => {
		await saveExecution({ belongingTo: owner });

		const response = await testServer.authAgentFor(owner).get('/executions').expect(200);

		expect(response.body.data.count).toBe(1);

		const [execution] = response.body.data.results;

		await testServer
			.authAgentFor(owner)
			.post('/executions/delete')
			.send({ ids: [execution.id] })
			.expect(200);

		const executions = await getAllExecutions();

		expect(executions).toHaveLength(0);
	});

	test('project editors can delete executions of project workflows', async () => {
		const teamProject = await createTeamProject();
		await linkUserToProject(member, teamProject, 'project:editor');
		const workflow = await createWorkflow({}, teamProject);
		const execution = await createSuccessfulExecution(workflow);

		await testServer
			.authAgentFor(member)
			.post('/executions/delete')
			.send({ ids: [execution.id] })
			.expect(200);

		expect(await getAllExecutions()).toHaveLength(0);
	});

	test('project viewers cannot delete executions of project workflows', async () => {
		const teamProject = await createTeamProject();
		await linkUserToProject(member, teamProject, 'project:viewer');
		const workflow = await createWorkflow({}, teamProject);
		const execution = await createSuccessfulExecution(workflow);

		await testServer
			.authAgentFor(member)
			.post('/executions/delete')
			.send({ ids: [execution.id] })
			.expect(404);

		expect(await getAllExecutions()).toHaveLength(1);
	});

	test('a custom project role needs execution:delete to delete executions, workflow:execute is not enough', async () => {
		const teamProject = await createTeamProject();
		const workflow = await createWorkflow({}, teamProject);
		const execution = await createSuccessfulExecution(workflow);
		const baseScopes = [
			'workflow:read',
			'workflow:list',
			'workflow:execute',
			'execution:read',
			'execution:list',
		];

		const withoutDelete = await createCustomRoleWithScopeSlugs(baseScopes, {
			roleType: 'project',
		});
		await linkUserToProject(member, teamProject, withoutDelete.slug);

		await testServer
			.authAgentFor(member)
			.post('/executions/delete')
			.send({ ids: [execution.id] })
			.expect(404);
		expect(await getAllExecutions()).toHaveLength(1);

		const withDelete = await createCustomRoleWithScopeSlugs([...baseScopes, 'execution:delete'], {
			roleType: 'project',
		});
		const otherMember = await createMember();
		await linkUserToProject(otherMember, teamProject, withDelete.slug);

		await testServer
			.authAgentFor(otherMember)
			.post('/executions/delete')
			.send({ ids: [execution.id] })
			.expect(200);
		expect(await getAllExecutions()).toHaveLength(0);
	});

	test('should hard-delete executions older than `deleteBefore`', async () => {
		await saveExecution({ belongingTo: owner });

		await testServer
			.authAgentFor(owner)
			.post('/executions/delete')
			.send({ deleteBefore: new Date(Date.now() + 60_000).toISOString() })
			.expect(200);

		const executions = await getAllExecutions();

		expect(executions).toHaveLength(0);
	});

	test('should reject an unparseable `deleteBefore`', async () => {
		await saveExecution({ belongingTo: owner });

		await testServer
			.authAgentFor(owner)
			.post('/executions/delete')
			.send({ deleteBefore: 'not-a-date' })
			.expect(400);

		const executions = await getAllExecutions();

		expect(executions).toHaveLength(1);
	});
});

describe('POST /executions/stop', () => {
	test('should not stop an execution we do not have access to', async () => {
		await saveExecution({ belongingTo: owner });
		const incorrectExecutionId = '1234';

		await testServer
			.authAgentFor(owner)
			.post(`/executions/${incorrectExecutionId}/stop`)
			.expect(400);
	});

	test('should stop an execution we have access to', async () => {
		const execution = await saveWaitingExecution({ belongingTo: owner });

		await testServer.authAgentFor(owner).post(`/executions/${execution.id}/stop`).expect(200);
	});
});
describe('POST /executions/:id/retry', () => {
	const baseScopes = ['workflow:read', 'workflow:list', 'workflow:execute'];

	/**
	 * A failed execution that a retry can continue. The retry run itself is mocked,
	 * so the test exercises the access check and the response, not the engine.
	 */
	const retryAs = async (scopes: string[]) => {
		const teamProject = await createTeamProject();
		const role = await createCustomRoleWithScopeSlugs(scopes, { roleType: 'project' });
		await linkUserToProject(member, teamProject, role.slug);
		const workflow = await createWorkflow({}, teamProject);
		const execution = await createExecution(
			{
				finished: false,
				status: 'error',
				data: stringify({
					resultData: { runData: { Canary: [] } },
					executionData: {
						contextData: {},
						nodeExecutionStack: [],
						metadata: {},
						waitingExecution: {},
						waitingExecutionSource: {},
					},
				}),
			},
			workflow,
		);

		const run = vi.spyOn(Container.get(WorkflowRunner), 'run').mockResolvedValue('999');
		const outcome = vi
			.spyOn(Container.get(ActiveExecutions), 'getPostExecutePromise')
			.mockResolvedValue({
				data: { resultData: { runData: {} } },
				mode: 'retry',
				startedAt: new Date(),
				finished: true,
				status: 'success',
				waitTill: null,
			} as unknown as IRun);

		const response = await testServer
			.authAgentFor(member)
			.post(`/executions/${execution.id}/retry`);

		const ran = run.mock.calls.length > 0;
		run.mockRestore();
		outcome.mockRestore();
		return { response, ran };
	};

	test('a custom project role without execution:read retries without the execution data', async () => {
		const { response, ran } = await retryAs(baseScopes);

		expect(response.statusCode).toBe(200);
		expect(ran).toBe(true);
		expect(response.body.data).toMatchObject({ id: '999', status: 'success' });
		expect(response.body.data).not.toHaveProperty('data');
		expect(response.body.data).not.toHaveProperty('workflowData');
	});

	test('a custom project role with execution:read retries with the execution data', async () => {
		const { response } = await retryAs([...baseScopes, 'execution:read']);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toMatchObject({ id: '999', status: 'success' });
		expect(response.body.data).toHaveProperty('data');
		expect(response.body.data).toHaveProperty('workflowData');
	});

	test('a custom project role without workflow:execute cannot retry an execution', async () => {
		const { response, ran } = await retryAs(['workflow:read', 'workflow:list', 'execution:read']);

		expect(response.statusCode).toBe(404);
		expect(ran).toBe(false);
	});
});

describe('POST /executions/:id/retry with private credentials', () => {
	/**
	 * A failed execution that ran as `executedBy` with a private credential.
	 * The retry run is mocked, so the test checks who may start it.
	 */
	const retryPrivateCredentialRun = async ({
		executedBy,
		retriedBy,
		loadWorkflow,
		runtimeData = {
			usesDynamicCredentials: true,
			executedByUserId: executedBy.id,
		},
	}: {
		executedBy: User;
		retriedBy: User;
		loadWorkflow: boolean;
		runtimeData?: Record<string, unknown>;
	}) => {
		const teamProject = await createTeamProject();
		await linkUserToProject(member, teamProject, 'project:editor');
		const workflow = await createWorkflow({}, teamProject);
		const execution = await createExecution(
			{
				finished: false,
				status: 'error',
				data: stringify({
					resultData: { runData: {} },
					executionData: {
						contextData: {},
						nodeExecutionStack: [],
						metadata: {},
						waitingExecution: {},
						waitingExecutionSource: {},
						runtimeData: {
							version: 1,
							establishedAt: Date.now(),
							source: 'manual',
							...runtimeData,
						},
					},
				}),
			},
			workflow,
		);

		const run = vi.spyOn(Container.get(WorkflowRunner), 'run').mockResolvedValue('999');
		const outcome = vi
			.spyOn(Container.get(ActiveExecutions), 'getPostExecutePromise')
			.mockResolvedValue({
				data: { resultData: { runData: {} } },
				mode: 'retry',
				startedAt: new Date(),
				finished: true,
				status: 'success',
				waitTill: null,
			} as unknown as IRun);

		const response = await testServer
			.authAgentFor(retriedBy)
			.post(`/executions/${execution.id}/retry`)
			.send({ loadWorkflow });

		const ran = run.mock.calls.length > 0;
		const runData = run.mock.calls[0]?.[0];
		run.mockRestore();
		outcome.mockRestore();
		return { response, ran, runData };
	};

	test.each([true, false])(
		'a project editor cannot retry a run of another user (loadWorkflow: %s)',
		async (loadWorkflow) => {
			const { response, ran } = await retryPrivateCredentialRun({
				executedBy: owner,
				retriedBy: member,
				loadWorkflow,
			});

			expect(response.statusCode).toBe(403);
			expect(ran).toBe(false);
		},
	);

	test('a project editor retries a run of another user without the original identity', async () => {
		const { response, ran, runData } = await retryPrivateCredentialRun({
			executedBy: owner,
			retriedBy: member,
			loadWorkflow: false,
			runtimeData: { credentials: 'encrypted-owner-identity' },
		});

		expect(response.statusCode).toBe(200);
		expect(ran).toBe(true);
		expect(runData?.executionData?.executionData?.runtimeData).not.toHaveProperty('credentials');
	});

	test('a project editor can retry their own run', async () => {
		const { response, ran } = await retryPrivateCredentialRun({
			executedBy: member,
			retriedBy: member,
			loadWorkflow: false,
		});

		expect(response.statusCode).toBe(200);
		expect(ran).toBe(true);
	});
});

describe('POST /executions/stopMany', () => {
	test('should not stop an execution we do not have access to', async () => {
		await saveWaitingExecution({ belongingTo: owner });

		const result = await testServer
			.authAgentFor(member)
			.post('/executions/stopMany')
			.send({ filter: { status: ['waiting'] } })
			.expect(200);

		expect(result.body.data.stopped).toBe(0);
	});

	test('should stop an execution we have access to', async () => {
		await saveWaitingExecution({ belongingTo: owner });

		const result = await testServer
			.authAgentFor(owner)
			.post('/executions/stopMany')
			.send({ filter: { status: ['waiting'] } })
			.expect(200);

		expect(result.body.data.stopped).toBe(1);
	});
});
