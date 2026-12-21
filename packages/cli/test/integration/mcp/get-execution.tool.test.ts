import { LicenseState } from '@n8n/backend-common';
import {
	createWorkflow,
	shareWorkflowWithUsers,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { stringify } from 'flatted';
import {
	createEmptyRunExecutionData,
	type ExecutionError,
	type INode,
	type IRunExecutionData,
} from 'n8n-workflow';

import { createExecution } from '../shared/db/executions';
import { createMember, createOwner } from '../shared/db/users';

import { ExecutionRedactionServiceProxy, TelemetryProxy } from '@n8n/backend-services';
import { ExecutionService } from '@/executions/execution.service';
import { createGetExecutionTool } from '@/modules/mcp/tools/get-execution.tool';
import { RedactionModule } from '@/modules/redaction/redaction.module';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

beforeAll(async () => {
	await testModules.loadModules(['mcp', 'redaction']);
	await testDb.init();
	// `loadModules` registers modules but never runs their `init`, which is what
	// hands the real implementation to `ExecutionRedactionServiceProxy`.
	await Container.get(RedactionModule).init();
});

afterAll(async () => {
	await testDb.terminate();
});

const telemetry = mockInstance(TelemetryProxy, { track: vi.fn() });

/**
 * Data redaction is licensed-gated, and `resolvePolicy` returns 'none' without it.
 */
const licenseState = mockInstance(LicenseState, {
	isDataRedactionLicensed: () => true,
});

const SECRET = 'super-secret-value';

const runExecutionData = (): IRunExecutionData => ({
	...createEmptyRunExecutionData(),
	resultData: {
		runData: {
			'HTTP Request': [
				{
					startTime: Date.now(),
					executionIndex: 0,
					executionTime: 1,
					executionStatus: 'success',
					source: [],
					data: { main: [[{ json: { secret: SECRET } }]] },
				},
			],
		},
	},
});

const MAX_DATA_SIZE_BYTES = 1024 * 1024;

const callTool = async (
	user: User,
	workflowId: string,
	executionId: string,
	includeData = true,
) => {
	const tool = createGetExecutionTool(
		user,
		Container.get(ExecutionService),
		Container.get(WorkflowFinderService),
		telemetry,
		Container.get(ExecutionRedactionServiceProxy),
		MAX_DATA_SIZE_BYTES,
	);

	return await tool.handler(
		{
			workflowId,
			executionId,
			includeData,
			nodeNames: undefined,
			truncateData: undefined,
		},
		{} as never,
	);
};

const itemOf = (result: Awaited<ReturnType<typeof callTool>>) => {
	const data = (result.structuredContent as { data: IRunExecutionData }).data;
	return data.resultData.runData['HTTP Request'][0].data?.main[0]?.[0];
};

const redactionInfoOf = (result: Awaited<ReturnType<typeof callTool>>) =>
	(result.structuredContent as { data: IRunExecutionData }).data.redactionInfo;

const setup = async ({ redact, owner }: { redact: boolean; owner: User }) => {
	const workflow = await createWorkflow(
		{
			settings: {
				availableInMCP: true,
				...(redact && { redactionPolicy: 'all' as const }),
			},
		},
		owner,
	);

	const execution = await createExecution(
		{ status: 'success', data: stringify(runExecutionData()) },
		workflow,
	);

	return { workflow, execution };
};

describe('get_workflow_execution applies the workflow redaction policy', () => {
	let owner: User;
	let member: User;

	beforeEach(async () => {
		await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow', 'User']);
		owner = await createOwner();
		member = await createMember();
		expect(licenseState.isDataRedactionLicensed()).toBe(true);
	});

	test('redacts for the owner, who may still reveal', async () => {
		const { workflow, execution } = await setup({ redact: true, owner });

		const result = await callTool(owner, workflow.id, execution.id);

		expect(itemOf(result)?.json).toEqual({});
		expect(redactionInfoOf(result)).toMatchObject({ isRedacted: true, canReveal: true });
	});

	test('redacts for a shared editor, who may not reveal', async () => {
		const { workflow, execution } = await setup({ redact: true, owner });
		await shareWorkflowWithUsers(workflow, [member]);

		const result = await callTool(member, workflow.id, execution.id);

		// The `workflow:editor` sharing role carries no `execution:reveal` scope.
		expect(itemOf(result)?.json).toEqual({});
		expect(redactionInfoOf(result)).toMatchObject({ isRedacted: true, canReveal: false });
	});

	test('leaves data untouched when the workflow has no redaction policy', async () => {
		const { workflow, execution } = await setup({ redact: false, owner });

		const result = await callTool(owner, workflow.id, execution.id);

		expect(itemOf(result)?.json).toEqual({ secret: SECRET });
		expect(redactionInfoOf(result)).toBeUndefined();
	});
});

describe('get_workflow_execution applies the display size limit', () => {
	let owner: User;

	beforeEach(async () => {
		await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow', 'User']);
		owner = await createOwner();
	});

	test('does not load execution data that is larger than the limit', async () => {
		const workflow = await createWorkflow({ settings: { availableInMCP: true } }, owner);
		const execution = await createExecution(
			{
				status: 'success',
				data: stringify(runExecutionData()),
				jsonSizeBytes: MAX_DATA_SIZE_BYTES + 1,
			},
			workflow,
		);

		const result = await callTool(owner, workflow.id, execution.id);

		expect(result.structuredContent).toMatchObject({
			execution: { id: execution.id, status: 'success' },
			data: null,
			dataTooLargeToDisplay: true,
		});
		expect(JSON.stringify(result.structuredContent)).not.toContain(SECRET);
	});

	test('loads execution data that is within the limit', async () => {
		const workflow = await createWorkflow({ settings: { availableInMCP: true } }, owner);
		const execution = await createExecution(
			{
				status: 'success',
				data: stringify(runExecutionData()),
				jsonSizeBytes: MAX_DATA_SIZE_BYTES - 1,
			},
			workflow,
		);

		const result = await callTool(owner, workflow.id, execution.id);

		expect(itemOf(result)?.json).toEqual({ secret: SECRET });
		expect(result.structuredContent).not.toHaveProperty('dataTooLargeToDisplay');
	});
});

describe('get_workflow_execution reports the failed node of a failed execution', () => {
	let owner: User;

	const httpNode: INode = {
		id: 'node-1',
		name: 'HTTP Request',
		type: 'n8n-nodes-base.httpRequest',
		typeVersion: 4,
		position: [0, 0],
		parameters: {},
	};

	// The stored form of a node error: a plain object without its class.
	const nodeError = {
		name: 'NodeApiError',
		message: 'Authorization failed - please check your credentials',
		description: 'Invalid API key',
		httpCode: '401',
	} as unknown as ExecutionError;

	const failedRunExecutionData = (): IRunExecutionData => ({
		...createEmptyRunExecutionData(),
		resultData: {
			runData: {
				'HTTP Request': [
					{
						startTime: Date.now(),
						executionIndex: 0,
						executionTime: 1,
						executionStatus: 'error',
						source: [],
						data: { main: [[{ json: { secret: SECRET } }]] },
						error: nodeError,
					},
				],
			},
			lastNodeExecuted: 'HTTP Request',
			error: nodeError,
		},
	});

	const setupFailedExecution = async ({
		redact = false,
		jsonSizeBytes,
	}: { redact?: boolean; jsonSizeBytes?: number } = {}) => {
		const workflow = await createWorkflow(
			{
				nodes: [httpNode],
				settings: {
					availableInMCP: true,
					...(redact && { redactionPolicy: 'all' as const }),
				},
			},
			owner,
		);
		const execution = await createExecution(
			{ status: 'error', data: stringify(failedRunExecutionData()), jsonSizeBytes },
			workflow,
		);

		return { workflow, execution };
	};

	beforeEach(async () => {
		await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow', 'User']);
		owner = await createOwner();
	});

	test('returns the failed node and no run data when includeData is false', async () => {
		const { workflow, execution } = await setupFailedExecution();

		const result = await callTool(owner, workflow.id, execution.id, false);

		expect(result.structuredContent).toEqual({
			execution: expect.objectContaining({ id: execution.id, status: 'error' }),
			failedNode: {
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				error: 'Authorization failed - please check your credentials — Invalid API key',
			},
		});
		expect(JSON.stringify(result.structuredContent)).not.toContain(SECRET);
	});

	test('returns only the error type and the HTTP status code when the workflow has a redaction policy', async () => {
		const { workflow, execution } = await setupFailedExecution({ redact: true });

		const result = await callTool(owner, workflow.id, execution.id, false);

		expect(result.structuredContent).toMatchObject({
			failedNode: {
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				error: 'NodeApiError error (401) (details hidden by n8n)',
			},
		});
		expect(JSON.stringify(result.structuredContent)).not.toContain('Invalid API key');
	});

	test('returns no failed node when the execution data is larger than the limit', async () => {
		const { workflow, execution } = await setupFailedExecution({
			jsonSizeBytes: MAX_DATA_SIZE_BYTES + 1,
		});

		const result = await callTool(owner, workflow.id, execution.id, false);

		expect(result.structuredContent).toEqual({
			execution: expect.objectContaining({ id: execution.id, status: 'error' }),
			dataTooLargeToDisplay: true,
		});
	});
});
