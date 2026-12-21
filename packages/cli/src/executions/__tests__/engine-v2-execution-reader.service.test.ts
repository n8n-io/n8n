import type {
	ExecutionSnapshot,
	ExecutionStatus,
	ExecutionProgressSnapshot,
	StepDetail,
	WorkflowDocument,
} from '@n8n/engine';
import { createRunExecutionData, type ExecutionStatus as ExecutionStatusV1 } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';

import {
	EngineV2ExecutionReader,
	type EngineV2SearchQuery,
	withCancellationError,
} from '../engine-v2-execution-reader.service';
import type { ExecutionIdV2 } from '../execution-id';

const EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa' as ExecutionIdV2;
const WORKFLOW_ID = 'wf-1';

const step = (overrides: Partial<StepDetail> = {}): StepDetail => ({
	id: 'step-1',
	nodeId: 'trigger-id',
	iteration: 0,
	status: 'completed',
	outputs: [[{ json: { hello: 'world' } }]],
	outputSources: null,
	error: null,
	createdAt: '2026-08-25T10:00:00.000Z',
	updatedAt: '2026-08-25T10:00:00.000Z',
	...overrides,
});

/** The workflow as it was when the run started, as the data plane stored it. */
const workflowDocument = (overrides: WorkflowDocument = {}): WorkflowDocument => ({
	id: WORKFLOW_ID,
	name: 'v2',
	nodes: [{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' }],
	connections: {},
	settings: { engineType: 'v2' },
	nodeGroups: [],
	...overrides,
});

const snapshot = (overrides: Partial<ExecutionSnapshot> = {}): ExecutionSnapshot => ({
	id: EXECUTION_ID,
	workflowId: WORKFLOW_ID,
	status: 'completed',
	mode: 'manual',
	hostMode: 'manual',
	graph: { nodes: [{ id: 'trigger-id', name: 'Trigger', type: 'trigger' }], edges: [], seeded: [] },
	workflow: workflowDocument(),
	parent: null,
	errorSource: null,
	createdAt: '2026-08-25T10:00:00.000Z',
	updatedAt: '2026-08-25T10:00:05.000Z',
	finishedAt: '2026-08-25T10:00:05.000Z',
	deadline: null,
	...overrides,
});

describe('EngineV2ExecutionReader', () => {
	const dataPlane = mock<EngineDataPlaneProxyService>();
	const reader = new EngineV2ExecutionReader(dataPlane);

	beforeEach(() => {
		vi.clearAllMocks();
		dataPlane.getExecution.mockResolvedValue(snapshot());
		dataPlane.searchExecutions.mockResolvedValue({ items: [], total: 0, nextCursor: null });
	});

	describe('findMany', () => {
		const query: EngineV2SearchQuery = { limit: 2 };
		it.each(['manual', 'webhook', 'trigger'] as const)(
			'forwards the mode %s as the host mode of a top-level execution',
			async (mode) => {
				await reader.findMany({ ...query, mode }, ['wf-1']);
				expect(dataPlane.searchExecutions).toHaveBeenCalledWith(
					expect.objectContaining({ hostMode: mode, hasParent: false }),
				);
			},
		);

		it('asks for sub-executions, whatever their host mode, for the integrated mode', async () => {
			await reader.findMany({ ...query, mode: 'integrated' }, ['wf-1']);
			const [request] = dataPlane.searchExecutions.mock.calls[0];
			expect(request.hasParent).toBe(true);
			expect(request.hostMode).toBeUndefined();
		});

		it('sends no mode filter when the caller asked for none', async () => {
			await reader.findMany(query, ['wf-1']);
			const [request] = dataPlane.searchExecutions.mock.calls[0];
			expect(request.hasParent).toBeUndefined();
			expect(request.hostMode).toBeUndefined();
		});

		it('maps supported statuses and drops statuses that the DP cannot match', async () => {
			await reader.findMany({ ...query, status: ['success', 'crashed', 'waiting'] }, 'all');
			expect(dataPlane.searchExecutions).toHaveBeenCalledWith(
				expect.objectContaining({ status: ['waiting', 'completed'] }),
			);
			dataPlane.searchExecutions.mockClear();
			// `crashed` has no v2 counterpart, so nothing is left to search for
			await reader.findMany({ ...query, status: ['crashed'] }, 'all');
			expect(dataPlane.searchExecutions).not.toHaveBeenCalled();
		});

		// Narrowing an unfiltered list to the mapped statuses would hide any status
		// the data plane adds later.
		it('sends no status filter when the caller asked for none', async () => {
			await reader.findMany(query, 'all');
			expect(dataPlane.searchExecutions).toHaveBeenCalledWith(
				expect.objectContaining({ status: undefined }),
			);
		});

		it('searches once, deduplicating the workflow IDs', async () => {
			const ids = Array.from({ length: 3 }, (_, i) => `wf-${i}`);

			await reader.findMany(query, [...ids, ids[0]]);

			expect(dataPlane.searchExecutions).toHaveBeenCalledTimes(1);
			expect(dataPlane.searchExecutions).toHaveBeenCalledWith(
				expect.objectContaining({ workflowIds: ids }),
			);
		});

		it('reports the page the data plane returned, without re-sorting it', async () => {
			dataPlane.searchExecutions.mockResolvedValue({
				items: [snapshot(), snapshot({ id: '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb' })],
				total: 8,
				nextCursor: { id: EXECUTION_ID, createdAt: '2026-08-25T10:00:00.000Z' },
			});

			const result = await reader.findMany(query, ['wf-1']);

			expect(result).toMatchObject({
				total: 8,
				hasMore: true,
				items: [
					{ id: EXECUTION_ID, annotation: { tags: [] } },
					{ id: '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb' },
				],
			});
			expect(dataPlane.getExecution).not.toHaveBeenCalled();
		});

		it('reads a page larger than one search in several searches', async () => {
			const cursor = { id: EXECUTION_ID, createdAt: '2026-08-25T10:00:00.000Z' };
			dataPlane.searchExecutions
				.mockResolvedValueOnce({
					items: Array.from({ length: 100 }, () => snapshot()),
					total: 150,
					nextCursor: cursor,
				})
				.mockResolvedValueOnce({
					items: Array.from({ length: 50 }, () => snapshot()),
					nextCursor: null,
				});

			const result = await reader.findMany({ limit: 150 }, 'all', { includeTotal: true });

			expect(dataPlane.searchExecutions).toHaveBeenCalledTimes(2);
			expect(dataPlane.searchExecutions).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({ limit: 100, before: undefined, includeTotal: true }),
			);
			expect(dataPlane.searchExecutions).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({ limit: 50, before: cursor, includeTotal: false }),
			);
			expect(result.items).toHaveLength(150);
			expect(result).toMatchObject({ total: 150, hasMore: false });
		});

		it('stops when the data plane has no more executions', async () => {
			dataPlane.searchExecutions.mockResolvedValueOnce({
				items: Array.from({ length: 30 }, () => snapshot()),
				nextCursor: null,
			});

			const result = await reader.findMany({ limit: 150 }, 'all');

			expect(dataPlane.searchExecutions).toHaveBeenCalledTimes(1);
			expect(result.items).toHaveLength(30);
			expect(result.hasMore).toBe(false);
		});

		// The data plane refuses a cursor together with a status-first order.
		it('searches once for a status-first order', async () => {
			dataPlane.searchExecutions.mockResolvedValueOnce({
				items: Array.from({ length: 100 }, () => snapshot()),
				nextCursor: { id: EXECUTION_ID, createdAt: '2026-08-25T10:00:00.000Z' },
			});

			const result = await reader.findMany({ limit: 150, order: { top: 'running' } }, 'all');

			expect(dataPlane.searchExecutions).toHaveBeenCalledTimes(1);
			expect(dataPlane.searchExecutions).toHaveBeenCalledWith(
				expect.objectContaining({ limit: 100 }),
			);
			expect(result.hasMore).toBe(true);
		});

		it('lists a sub-execution in integrated mode, whatever host mode it inherited', async () => {
			dataPlane.searchExecutions.mockResolvedValue({
				items: [
					snapshot({ mode: 'production', hostMode: 'webhook' }),
					snapshot({
						id: '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb',
						mode: 'production',
						hostMode: 'webhook',
						parent: { executionId: EXECUTION_ID, stepId: 'step-1', awaited: true },
					}),
				],
				total: 2,
				nextCursor: null,
			});

			const result = await reader.findMany(query, ['wf-1']);

			expect(result.items.map((item) => item.mode)).toEqual(['webhook', 'integrated']);
		});

		// Splitting a wider scope across searches can come later; until then the
		// request fails rather than silently reporting a partial list.
		it('rejects a scope wider than one search takes', async () => {
			const ids = Array.from({ length: 10_001 }, (_, i) => `wf-${i}`);

			await expect(reader.findMany(query, ids)).rejects.toThrow(
				'Cannot search executions across more than 10000 workflows',
			);
			expect(dataPlane.searchExecutions).not.toHaveBeenCalled();
		});

		it('accepts a scope right at the cap', async () => {
			const ids = Array.from({ length: 10_000 }, (_, i) => `wf-${i}`);

			await expect(reader.findMany(query, ids)).resolves.toMatchObject({ items: [] });
			expect(dataPlane.searchExecutions).toHaveBeenCalledTimes(1);
		});

		it('counts only when the caller asks, since a total costs an extra scan', async () => {
			await reader.findMany(query, 'all');
			expect(dataPlane.searchExecutions).toHaveBeenCalledWith(
				expect.objectContaining({ includeTotal: false }),
			);

			await reader.findMany(query, 'all', { includeTotal: true });
			expect(dataPlane.searchExecutions).toHaveBeenLastCalledWith(
				expect.objectContaining({ includeTotal: true }),
			);
		});

		it('passes date bounds and the DP source position independently', async () => {
			await reader.findMany(
				{
					...query,
					startedBefore: '2026-09-01',
					before: { id: EXECUTION_ID, timestamp: '2026-08-30T00:00:00.000Z' },
				},
				'all',
			);
			expect(dataPlane.searchExecutions).toHaveBeenCalledWith(
				expect.objectContaining({
					createdBefore: '2026-09-01T00:00:00.000Z',
					before: { id: EXECUTION_ID, createdAt: '2026-08-30T00:00:00.000Z' },
				}),
			);
		});
	});

	describe('findLatest', () => {
		beforeEach(() => {
			dataPlane.findLatestExecution.mockResolvedValue(snapshot({ steps: [step()] }));
		});

		it('reads the newest match and its run data in one round trip', async () => {
			const result = await reader.findLatest({ status: ['success'] }, [WORKFLOW_ID]);

			expect(dataPlane.findLatestExecution).toHaveBeenCalledTimes(1);
			expect(dataPlane.findLatestExecution).toHaveBeenCalledWith({
				workflowIds: [WORKFLOW_ID],
				status: ['completed'],
				hostMode: undefined,
				createdAfter: undefined,
				createdBefore: undefined,
			});
			expect(dataPlane.searchExecutions).not.toHaveBeenCalled();
			expect(dataPlane.getExecution).not.toHaveBeenCalled();
			expect(result).toMatchObject({
				id: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				status: 'success',
				data: expect.objectContaining({
					resultData: expect.objectContaining({
						runData: { Trigger: [expect.objectContaining({ executionStatus: 'success' })] },
					}),
				}),
				workflowData: expect.objectContaining({ id: WORKFLOW_ID }),
			});
		});

		it('returns undefined when nothing matches', async () => {
			dataPlane.findLatestExecution.mockResolvedValue(undefined);

			await expect(reader.findLatest({}, [WORKFLOW_ID])).resolves.toBeUndefined();
		});

		it('asks nothing for an empty scope', async () => {
			await expect(reader.findLatest({}, [])).resolves.toBeUndefined();

			expect(dataPlane.findLatestExecution).not.toHaveBeenCalled();
		});

		it('asks nothing for a status the data plane cannot match', async () => {
			await expect(
				reader.findLatest({ status: ['crashed' as ExecutionStatusV1] }, [WORKFLOW_ID]),
			).resolves.toBeUndefined();

			expect(dataPlane.findLatestExecution).not.toHaveBeenCalled();
		});

		it('returns undefined when the stored workflow cannot be read', async () => {
			dataPlane.findLatestExecution.mockResolvedValue(
				snapshot({ workflow: { nodes: 'not-a-list' } }),
			);

			await expect(reader.findLatest({}, [WORKFLOW_ID])).resolves.toBeUndefined();
		});
	});

	describe('findReference', () => {
		it('returns only execution identity without requesting steps', async () => {
			await expect(reader.findReference(EXECUTION_ID)).resolves.toEqual({
				id: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
			});
			expect(dataPlane.getExecution).toHaveBeenCalledWith(EXECUTION_ID, {
				includeSteps: false,
			});
		});

		it('returns the identity even when the workflow snapshot is unavailable', async () => {
			dataPlane.getExecution.mockResolvedValue(snapshot({ workflow: {} }));

			await expect(reader.findReference(EXECUTION_ID)).resolves.toEqual({
				id: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
			});
		});

		it('returns undefined when the execution is missing', async () => {
			dataPlane.getExecution.mockResolvedValue(undefined);

			await expect(reader.findReference(EXECUTION_ID)).resolves.toBeUndefined();
		});

		it('rejects a response that identifies a different execution', async () => {
			dataPlane.getExecution.mockResolvedValue(
				snapshot({ id: '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb' }),
			);

			await expect(reader.findReference(EXECUTION_ID)).rejects.toThrow(
				'The execution response does not match the requested execution.',
			);
		});

		it('leaves provider failures to the caller', async () => {
			const error = new Error('Data plane unavailable');
			dataPlane.getExecution.mockRejectedValue(error);

			await expect(reader.findReference(EXECUTION_ID)).rejects.toBe(error);
		});
	});

	describe('fromSnapshot', () => {
		it('maps a snapshot the caller already holds, without a read', async () => {
			const result = await reader.fromSnapshot(snapshot({ status: 'waiting', finishedAt: null }));

			expect(dataPlane.getExecution).not.toHaveBeenCalled();
			expect(result).toEqual(
				expect.objectContaining({ id: EXECUTION_ID, status: 'waiting', finished: false }),
			);
		});
	});

	describe('findProgress', () => {
		const progressSnapshot = (
			overrides: Partial<ExecutionProgressSnapshot> = {},
		): ExecutionProgressSnapshot => ({
			id: EXECUTION_ID,
			workflowId: WORKFLOW_ID,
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
					nodeId: 'slow-id',
					iteration: 0,
					status: 'running',
					createdAt: '2026-08-25T10:00:01.000Z',
					updatedAt: '2026-08-25T10:00:01.000Z',
				},
			],
			subExecutions: [],
			...overrides,
		});

		it('returns the v1 status and the runs of each node by node id, with no data', async () => {
			dataPlane.getExecutionProgress.mockResolvedValue(progressSnapshot());

			await expect(reader.findProgress(EXECUTION_ID, [WORKFLOW_ID])).resolves.toEqual({
				id: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				status: 'running',
				runsByNodeId: {
					'trigger-id': [
						{
							startTime: Date.parse('2026-08-25T10:00:00.000Z'),
							executionTime: 250,
							executionIndex: 0,
							source: [],
							executionStatus: 'success',
						},
					],
					'slow-id': [
						{
							startTime: Date.parse('2026-08-25T10:00:01.000Z'),
							executionTime: 0,
							executionIndex: 1,
							source: [],
							executionStatus: 'running',
						},
					],
				},
			});
			expect(dataPlane.getExecutionProgress).toHaveBeenCalledWith(EXECUTION_ID);
		});

		it('maps the status of the execution to its v1 status', async () => {
			dataPlane.getExecutionProgress.mockResolvedValue(
				progressSnapshot({ status: 'completed', steps: [] }),
			);

			await expect(reader.findProgress(EXECUTION_ID, [WORKFLOW_ID])).resolves.toMatchObject({
				status: 'success',
				runsByNodeId: {},
			});
		});

		it('returns undefined for an execution the data plane does not have', async () => {
			dataPlane.getExecutionProgress.mockResolvedValue(undefined);

			await expect(reader.findProgress(EXECUTION_ID, [WORKFLOW_ID])).resolves.toBeUndefined();
		});

		it('returns undefined for an execution of a workflow the caller cannot read', async () => {
			dataPlane.getExecutionProgress.mockResolvedValue(progressSnapshot());

			await expect(reader.findProgress(EXECUTION_ID, ['other-wf'])).resolves.toBeUndefined();
		});
	});

	describe('findOne', () => {
		it('should map the snapshot onto an execution response', async () => {
			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(dataPlane.getExecution).toHaveBeenCalledWith(EXECUTION_ID, { includeSteps: true });
			expect(result).toEqual({
				id: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				mode: 'manual',
				status: 'success',
				finished: true,
				createdAt: new Date('2026-08-25T10:00:00.000Z'),
				startedAt: new Date('2026-08-25T10:00:00.000Z'),
				stoppedAt: new Date('2026-08-25T10:00:05.000Z'),
				storedAt: 'db',
				// The run-data mapping has its own tests. This one checks the envelope.
				data: expect.objectContaining({
					version: 1,
					resultData: expect.objectContaining({ runData: {} }),
				}),
				// `mock<T>` adds proxy symbols that break deep equality. The exact
				// field set has its own test.
				workflowData: expect.objectContaining({ id: WORKFLOW_ID, name: 'v2' }),
				customData: {},
				annotation: { tags: [] },
			});
		});

		it('should carry the workflow, so the redaction policy is resolvable', async () => {
			dataPlane.getExecution.mockResolvedValue(
				snapshot({ workflow: workflowDocument({ settings: { redactionPolicy: 'all' } }) }),
			);

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			// The policy that was in force when the run started, not the current one.
			expect(result?.workflowData.settings?.redactionPolicy).toBe('all');
		});

		it('should report the pin data the run used, the way v1 does', async () => {
			const pinData = { Trigger: [{ json: { pinned: true } }] };
			dataPlane.getExecution.mockResolvedValue(
				snapshot({ workflow: workflowDocument({ pinData }) }),
			);

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.data.resultData.pinData).toEqual(pinData);
			// The editor reads the pin marker off `resultData`, not off the workflow.
			expect(result?.workflowData).not.toHaveProperty('pinData');
		});

		it('should report the same narrow workflow projection the v1 path reports', async () => {
			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			// Anything wider leaks the raw row, such as `shared` and its project.
			expect(Object.keys(result?.workflowData ?? {}).sort()).toEqual([
				'connections',
				'id',
				'name',
				'nodeGroups',
				'nodes',
				'settings',
			]);
		});

		it.each<[ExecutionStatus, ExecutionStatusV1, boolean]>([
			['queued', 'new', false],
			['running', 'running', false],
			['waiting', 'waiting', false],
			['completed', 'success', true],
			['failed', 'error', false],
			['cancelled', 'canceled', false],
		])('should map status %j to %j', async (status, expected, finished) => {
			dataPlane.getExecution.mockResolvedValue(snapshot({ status }));

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.status).toBe(expected);
			expect(result?.finished).toBe(finished);
		});

		it.each(['manual', 'webhook', 'trigger'] as const)(
			'should preserve the %s execution mode',
			async (mode) => {
				dataPlane.getExecution.mockResolvedValue(
					snapshot({ mode: mode === 'manual' ? 'manual' : 'production', hostMode: mode }),
				);

				const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

				expect(result?.mode).toBe(mode);
			},
		);

		it('should report a sub-execution in integrated mode, whatever host mode it inherited', async () => {
			dataPlane.getExecution.mockResolvedValue(
				snapshot({
					mode: 'production',
					hostMode: 'webhook',
					parent: { executionId: 'parent-id', stepId: 'step-1', awaited: true },
				}),
			);

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.mode).toBe('integrated');
		});

		describe('an error execution', () => {
			const errorSource = { executionId: 'failed-exec', workflowId: 'failed-wf' };

			beforeEach(() => {
				dataPlane.getExecution.mockResolvedValue(
					snapshot({ mode: 'production', hostMode: 'error', errorSource, steps: [step()] }),
				);
			});

			it('should report the error mode, as v1 does', async () => {
				const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

				expect(result?.mode).toBe('error');
			});

			it('should note the failed execution as the parent on the trigger task', async () => {
				const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

				expect(result?.data.resultData.runData.Trigger[0].metadata).toEqual({
					parentExecution: errorSource,
				});
			});
		});

		it('should leave stoppedAt unset while the execution is unfinished', async () => {
			dataPlane.getExecution.mockResolvedValue(snapshot({ status: 'running', finishedAt: null }));

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.stoppedAt).toBeUndefined();
		});

		it('should map the steps onto run data keyed by node name', async () => {
			dataPlane.getExecution.mockResolvedValue(snapshot({ steps: [step()] }));

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.data.resultData.runData).toEqual({
				Trigger: [
					expect.objectContaining({
						executionStatus: 'success',
						data: { main: [[{ json: { hello: 'world' } }]] },
					}),
				],
			});
		});

		it('should note the parent execution on the trigger task of a sub-execution', async () => {
			const parentId = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb';
			dataPlane.getExecution.mockResolvedValue(
				snapshot({
					steps: [step()],
					parent: { executionId: parentId, stepId: 'step-call', awaited: true },
					parentWorkflowId: 'wf-parent',
					subExecutions: [],
				}),
			);

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.data.resultData.runData.Trigger[0].metadata).toEqual({
				parentExecution: { executionId: parentId, workflowId: 'wf-parent' },
			});
		});

		it('should note the sub-executions on the steps that started them', async () => {
			const subId = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfc';
			dataPlane.getExecution.mockResolvedValue(
				snapshot({
					steps: [step()],
					parentWorkflowId: null,
					subExecutions: [{ executionId: subId, workflowId: 'wf-sub', stepId: 'step-1' }],
				}),
			);

			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.data.resultData.runData.Trigger[0].metadata).toEqual({
				subExecution: { executionId: subId, workflowId: 'wf-sub' },
				subExecutionsCount: 1,
			});
		});

		it('should read the execution once, with its links', async () => {
			dataPlane.getExecution.mockResolvedValue(snapshot({ steps: [step()] }));

			await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(dataPlane.getExecution).toHaveBeenCalledTimes(1);
			expect(dataPlane.searchExecutions).not.toHaveBeenCalled();
		});

		it('should report empty run data when the snapshot carries no steps', async () => {
			const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

			expect(result?.data.resultData.runData).toEqual({});
		});

		it('should return undefined when the data plane holds no such execution', async () => {
			dataPlane.getExecution.mockResolvedValue(undefined);

			await expect(reader.findOne(EXECUTION_ID, [WORKFLOW_ID])).resolves.toBeUndefined();
		});

		it('should return undefined when the workflow is not accessible to the caller', async () => {
			await expect(reader.findOne(EXECUTION_ID, ['other-wf'])).resolves.toBeUndefined();
		});

		it.each([
			['is empty', {}],
			['has no nodes', { id: WORKFLOW_ID, name: 'v2', connections: {} }],
			['has a non-array nodes', { nodes: 'Trigger' }],
		])('should return undefined when the stored workflow %s', async (_case, workflow) => {
			// Redaction walks `nodes` unguarded, so an unusable document must read
			// as no execution rather than reach it.
			dataPlane.getExecution.mockResolvedValue(snapshot({ workflow }));

			await expect(reader.findOne(EXECUTION_ID, [WORKFLOW_ID])).resolves.toBeUndefined();
		});

		describe('without the run data', () => {
			it('should not ask the data plane for the steps', async () => {
				const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID], { includeData: false });

				expect(dataPlane.getExecution).toHaveBeenCalledWith(EXECUTION_ID, { includeSteps: false });
				expect(result).toEqual({
					id: EXECUTION_ID,
					workflowId: WORKFLOW_ID,
					mode: 'manual',
					status: 'success',
					finished: true,
					createdAt: new Date('2026-08-25T10:00:00.000Z'),
					startedAt: new Date('2026-08-25T10:00:00.000Z'),
					stoppedAt: new Date('2026-08-25T10:00:05.000Z'),
					storedAt: 'db',
				});
			});

			// Absent data and empty data must stay tellable apart.
			it('should report no data at all, rather than empty data', async () => {
				const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID], { includeData: false });

				expect(result).not.toHaveProperty('data');
			});

			it('should return undefined when the stored workflow is unusable', async () => {
				// The same reads as the data mode, so a status cannot appear in one
				// mode and vanish in the other.
				dataPlane.getExecution.mockResolvedValue(snapshot({ workflow: { nodes: 'Trigger' } }));

				await expect(
					reader.findOne(EXECUTION_ID, [WORKFLOW_ID], { includeData: false }),
				).resolves.toBeUndefined();
			});

			it('should return undefined when the workflow is not accessible to the caller', async () => {
				await expect(
					reader.findOne(EXECUTION_ID, ['other-wf'], { includeData: false }),
				).resolves.toBeUndefined();
			});
		});

		describe('reporting the workflow that ran', () => {
			it('should report the node name from the run, not a later rename', async () => {
				dataPlane.getExecution.mockResolvedValue(snapshot({ steps: [step()] }));

				const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

				// The live workflow may now call this node anything; the read does not
				// consult it. The name matches the run-data key built from the graph.
				expect(result?.workflowData.nodes).toEqual([
					{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
				]);
				expect(Object.keys(result?.data.resultData.runData ?? {})).toEqual(['Trigger']);
			});

			it('should report a node the live workflow no longer has', async () => {
				dataPlane.getExecution.mockResolvedValue(
					snapshot({
						workflow: workflowDocument({
							nodes: [
								{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
								{ name: 'Deleted Later', type: 'n8n-nodes-base.set' },
							],
						}),
					}),
				);

				const result = await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

				expect(result?.workflowData.nodes.map((node) => node.name)).toEqual([
					'Trigger',
					'Deleted Later',
				]);
			});

			it('should never read the workflow off the control plane', async () => {
				await reader.findOne(EXECUTION_ID, [WORKFLOW_ID]);

				// One round trip, and it is the data plane's. The reader has no
				// workflow repository to reach for.
				expect(dataPlane.getExecution).toHaveBeenCalledTimes(1);
			});
		});
	});

	describe('findOne with an access check', () => {
		it('asks the check about the workflow of the execution, then maps the snapshot', async () => {
			const canRead = vi.fn().mockResolvedValue(true);

			const result = await reader.findOne(EXECUTION_ID, canRead);

			expect(canRead).toHaveBeenCalledWith(WORKFLOW_ID);
			expect(dataPlane.getExecution).toHaveBeenCalledWith(EXECUTION_ID, { includeSteps: true });
			expect(result?.id).toBe(EXECUTION_ID);
			expect(result?.data.resultData.runData).toEqual({});
		});

		it('returns undefined when the check refuses the workflow', async () => {
			const canRead = vi.fn().mockResolvedValue(false);

			await expect(reader.findOne(EXECUTION_ID, canRead)).resolves.toBeUndefined();
			await expect(
				reader.findOne(EXECUTION_ID, canRead, { includeData: false }),
			).resolves.toBeUndefined();
		});

		it('does not run the check when the data plane holds no such execution', async () => {
			dataPlane.getExecution.mockResolvedValue(undefined);
			const canRead = vi.fn().mockResolvedValue(true);

			await expect(reader.findOne(EXECUTION_ID, canRead)).resolves.toBeUndefined();
			expect(canRead).not.toHaveBeenCalled();
		});

		it('reads the status without the steps', async () => {
			dataPlane.getExecution.mockResolvedValue(snapshot({ status: 'running', finishedAt: null }));

			const result = await reader.findOne(EXECUTION_ID, async () => true, {
				includeData: false,
			});

			expect(dataPlane.getExecution).toHaveBeenCalledWith(EXECUTION_ID, { includeSteps: false });
			expect(result?.status).toBe('running');
		});
	});
});

describe('withCancellationError', () => {
	const finishedAt = '2026-08-25T10:00:05.000Z';

	it.each([
		['at the deadline', 'cancelled', finishedAt, 'TimeoutExecutionCancelledError'],
		[
			'after the deadline',
			'cancelled',
			'2026-08-25T10:00:04.000Z',
			'TimeoutExecutionCancelledError',
		],
		[
			'before the deadline',
			'cancelled',
			'2026-08-25T10:00:06.000Z',
			'ManualExecutionCancelledError',
		],
		['with no deadline', 'cancelled', null, 'ManualExecutionCancelledError'],
		['that did not end cancelled', 'completed', finishedAt, undefined],
	] as const)('reports an execution %s as v1 does', (_name, status, deadline, expected) => {
		const data = withCancellationError(
			snapshot({ status, finishedAt, deadline }),
			createRunExecutionData({ executionData: null }),
		);

		expect(data.resultData.error?.constructor.name).toBe(expected);
	});
});
