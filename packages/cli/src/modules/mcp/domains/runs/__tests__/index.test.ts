import {
	ExecutionRedactionServiceProxy,
	InstanceWriteAccessService,
	WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import { type IExecutionResponse, User, WorkflowEntity, WorkflowHistory } from '@n8n/db';
import {
	createRunExecutionData,
	type INode,
	type IWorkflowExecuteAdditionalData,
	WorkflowOperationError,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { workflowRuns } from '../index';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';

import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionService } from '@/executions/execution.service';
import * as additionalData from '@/workflow-execute-additional-data';
import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowService } from '@/workflows/workflow.service';

function node(name: string, type: string): INode {
	return { id: name, name, type, typeVersion: 1, position: [0, 0], parameters: {} };
}

describe('execute_workflow', () => {
	const finder = mockInstance(WorkflowFinderService);
	const executor = mockInstance(WorkflowExecutionService);
	const workflows = mockInstance(WorkflowService);
	const config = mockInstance(WorkflowsConfig);
	const versions = mockInstance(WorkflowVersionedSettingsService);
	const publication = mockInstance(WorkflowPublishedDataService);
	const protection = mockInstance(InstanceWriteAccessService);
	const executions = mockInstance(ExecutionService);
	const persistence = mockInstance(ExecutionPersistence);
	const redaction = mockInstance(ExecutionRedactionServiceProxy);
	const catalog = new Catalog(workflowRuns());
	const call: Call = {
		user: Object.assign(new User(), { id: 'user' }),
		ctx: {},
		scopes: ['workflow:execute'],
		signal: new AbortController().signal,
	};
	const run = async (input = {}, caller = call) =>
		await catalog.execute(caller, 'execute_workflow', { workflowId: 'wf', ...input });
	const reader: Call = { ...call, scopes: ['workflow:execute', 'execution:read'] };
	let workflow: WorkflowEntity;

	beforeEach(() => {
		vi.clearAllMocks();
		config.useWorkflowPublicationService = false;
		protection.isReadOnly.mockReturnValue(false);
		workflow = Object.assign(new WorkflowEntity(), {
			id: 'wf',
			nodes: [node('Start', 'n8n-nodes-base.manualTrigger'), node('End', 'n8n-nodes-base.noOp')],
			connections: { Start: { main: [[{ node: 'End', type: 'main', index: 0 }]] } },
		});
		finder.findWorkflowForUser.mockResolvedValue(workflow);
		finder.findWorkflowHeadForUser.mockResolvedValue(workflow);
		executor.executeManually.mockResolvedValue({ executionId: '12' });
	});

	it('refuses workflows outside the caller role', async () => {
		finder.findWorkflowForUser.mockResolvedValue(null);
		await expect(run()).rejects.toThrow('Workflow not available.');
	});

	it('refuses archived workflows', async () => {
		workflow.isArchived = true;
		await expect(run()).rejects.toThrow('Workflow not available.');
	});

	it('runs a permitted draft even when the old workflow flag is false', async () => {
		workflow.settings = { availableInMCP: false };
		await expect(run()).resolves.toEqual({ executionId: '12', status: 'started' });
	});

	it.each(['manual', 'production'])('refuses %s runs on a protected instance', async (mode) => {
		protection.isReadOnly.mockReturnValue(true);
		await expect(run({ mode })).rejects.toThrow('read-only');
	});

	it('does not fall back to the draft for an unpublished workflow', async () => {
		await expect(run({ mode: 'production' })).rejects.toThrow('No published version');
	});

	it('refuses ambiguous triggers and invalid partial runs', async () => {
		workflow.nodes.push(node('Other', 'n8n-nodes-base.manualTrigger'));
		await expect(run()).rejects.toThrow('Select one enabled trigger');
		await expect(run({ triggerNode: 'Other', destinationNode: 'End' })).rejects.toThrow(
			'Select one enabled trigger',
		);
		await expect(run({ mode: 'production', destinationNode: 'End' })).rejects.toThrow(
			'Partial runs',
		);
	});

	it('runs the saved draft as the caller and returns only a receipt without execution read access', async () => {
		await expect(run()).resolves.toEqual({ executionId: '12', status: 'started' });
		expect(finder.findWorkflowForUser).toHaveBeenCalledWith(
			'wf',
			call.user,
			['workflow:execute'],
			expect.objectContaining({ ctx: call.ctx }),
		);
		expect(executor.executeManually).toHaveBeenCalledWith({
			user: call.user,
			workflowData: workflow,
			payload: { triggerToStartFrom: { name: 'Start' } },
			waitForWebhook: false,
		});
		expect(workflows.emitWorkflowExecuted).toHaveBeenCalledWith(call.user, workflow, '12');
	});

	it('runs a draft through a selected destination with temporary webhook input', async () => {
		workflow.nodes[0] = node('Start', 'n8n-nodes-base.webhook');
		workflow.nodes.push(node('Other', 'n8n-nodes-base.manualTrigger'));
		await run({ triggerNode: 'Start', inputs: { body: { id: 2 } }, destinationNode: 'End' });
		expect(executor.executeManually).toHaveBeenCalledWith(
			expect.objectContaining({
				payload: {
					triggerToStartFrom: { name: 'Start' },
					destinationNode: { nodeName: 'End', mode: 'inclusive' },
				},
				workflowData: expect.objectContaining({
					pinData: { Start: [{ json: { params: {}, headers: {}, query: {}, body: { id: 2 } } }] },
				}),
			}),
		);
		expect(workflow.pinData).toBeFalsy();
	});

	it('refuses an interactive form step but allows a draft that stops before it', async () => {
		workflow.nodes.push(node('Form', 'n8n-nodes-base.form'));
		workflow.connections.End = { main: [[{ node: 'Form', type: 'main', index: 0 }]] };
		await expect(run()).rejects.toThrow('interactive');
		await expect(run({ destinationNode: 'End' })).resolves.toEqual({
			executionId: '12',
			status: 'started',
		});
	});

	it('checks the selected published chat branch before it can wait for a reply', async () => {
		workflow.activeVersion = Object.assign(new WorkflowHistory(), {
			nodes: [
				node('Other', '@n8n/n8n-nodes-langchain.chatTrigger'),
				node('Start', '@n8n/n8n-nodes-langchain.chatTrigger'),
				node('End', '@n8n/n8n-nodes-langchain.chat'),
			],
			connections: workflow.connections,
		});
		await expect(
			run({ mode: 'production', triggerNode: 'Start', inputs: { chatInput: 'hello' } }),
		).rejects.toThrow('interactive');
	});

	it.each(['manual', 'production'])(
		'refuses an ambiguous webhook output in %s mode',
		async (mode) => {
			workflow.nodes[0] = {
				...node('Start', 'n8n-nodes-base.webhook'),
				parameters: { multipleMethods: true, httpMethod: ['GET', 'POST'] },
			};
			workflow.activeVersion = Object.assign(new WorkflowHistory(), {
				nodes: workflow.nodes,
				connections: workflow.connections,
			});
			await expect(run({ mode, inputs: { body: { id: 7 } } })).rejects.toThrow('HTTP method');
		},
	);

	it('seeds missing sub-workflow fields like the production trigger', async () => {
		workflow.nodes[0] = {
			...node('Start', 'n8n-nodes-base.executeWorkflowTrigger'),
			typeVersion: 1.2,
			parameters: {
				inputSource: 'workflowInputs',
				workflowInputs: { values: [{ name: 'count', type: 'number' }, { name: 'title' }] },
			},
		};
		await run({ inputs: { count: '5' } });
		expect(executor.executeManually).toHaveBeenCalledWith(
			expect.objectContaining({
				workflowData: expect.objectContaining({
					pinData: { Start: [{ json: { count: 5, title: null } }] },
				}),
			}),
		);
	});

	it.each([true, false])(
		'runs the published graph without draft pins (publication service: %s)',
		async (useMapping) => {
			config.useWorkflowPublicationService = useMapping;
			const webhook = node('Published', 'n8n-nodes-base.webhook');
			const publishedVersion = Object.assign(new WorkflowHistory(), {
				versionId: 'v1',
				nodes: [webhook],
				connections: {},
			});
			if (useMapping) {
				publication.getPublishedWorkflowData.mockResolvedValue({ workflow, publishedVersion });
			} else {
				workflow.activeVersion = publishedVersion;
			}
			workflow.pinData = { Published: [{ json: { stale: true } }] };
			versions.forPublishedRun.mockReturnValue({ timezone: 'UTC' });
			vi.spyOn(additionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>({ userId: 'user' }),
			);
			executor.runWorkflow.mockResolvedValue('16');
			await expect(run({ mode: 'production', inputs: { body: { id: 7 } } })).resolves.toEqual({
				executionId: '16',
				status: 'started',
			});
			expect(executor.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					versionId: 'v1',
					nodes: [webhook],
					connections: {},
					pinData: undefined,
					settings: { timezone: 'UTC' },
				}),
				webhook,
				[[{ json: { body: { id: 7 }, headers: {}, query: {}, params: {} } }]],
				expect.objectContaining({ userId: 'user' }),
				'webhook',
			);
		},
	);

	it('reports the last output after viewer redaction without binary data or intermediate nodes', async () => {
		const times = { source: [], executionTime: 0, startTime: 0, executionIndex: 0 };
		const item = { json: { value: 1 }, binary: { file: { data: 'file', mimeType: 'text/plain' } } };
		const data = createRunExecutionData({
			resultData: {
				lastNodeExecuted: 'End',
				runData: {
					Start: [{ ...times, data: { main: [[{ json: { early: true } }]] } }],
					End: [{ ...times, data: { main: [[item]] } }],
				},
			},
		});
		const execution = Object.assign(mock<IExecutionResponse>(), {
			id: '12',
			workflowId: 'wf',
			status: 'success',
			data,
		});
		executions.findOneAcrossEngines.mockResolvedValue(execution);
		persistence.findSingleExecution.mockResolvedValue(execution);
		redaction.processExecution.mockImplementationOnce(async (visible) => {
			item.json = { value: 2 };
			return visible;
		});
		await expect(run({}, reader)).resolves.toEqual({
			executionId: '12',
			status: 'success',
			lastNodeExecuted: 'End',
			output: [{ value: 2 }],
		});
		expect(redaction.processExecution).toHaveBeenCalledWith(execution, { user: call.user });
	});

	it('returns only safe technical metadata for errors', async () => {
		const data = createRunExecutionData({
			resultData: {
				lastNodeExecuted: 'End',
				runData: {},
				error: new WorkflowOperationError('internal message'),
			},
		});
		const execution = Object.assign(mock<IExecutionResponse>(), {
			id: '12',
			workflowId: 'wf',
			status: 'error',
			data,
		});
		executions.findOneAcrossEngines.mockResolvedValue(execution);
		persistence.findSingleExecution.mockResolvedValue(execution);
		await expect(run({}, reader)).resolves.toEqual({
			executionId: '12',
			status: 'error',
			lastNodeExecuted: 'End',
			error: { type: 'WorkflowOperationError' },
		});
	});

	it('reports progress without returning incomplete node output', async () => {
		executions.findOneAcrossEngines.mockResolvedValue(mock({ status: 'running' }));
		await expect(run({ waitMs: 0 }, reader)).resolves.toEqual({
			executionId: '12',
			status: 'running',
		});
	});

	it('does not return execution data when project access ends', async () => {
		finder.findWorkflowHeadForUser.mockResolvedValue(null);
		await expect(run({}, reader)).resolves.toEqual({ executionId: '12', status: 'started' });
		expect(finder.findWorkflowHeadForUser).toHaveBeenCalledWith('wf', call.user, [
			'execution:read',
		]);
	});

	it.each([true, false])('stops an interrupted run only with permission: %s', async (mayStop) => {
		const controller = new AbortController();
		executions.stop.mockRejectedValueOnce(new Error('Execution already stopped'));
		executions.findOneAcrossEngines.mockImplementationOnce(async () => {
			controller.abort();
			return mock({ status: 'running' });
		});
		const caller: Call = {
			...reader,
			signal: controller.signal,
			scopes: mayStop ? [...reader.scopes, 'execution:stop'] : reader.scopes,
		};
		await expect(run({}, caller)).rejects.toMatchObject({ name: 'AbortError' });
		if (mayStop) expect(executions.stop).toHaveBeenCalledWith('12', ['wf']);
		else expect(executions.stop).not.toHaveBeenCalled();
	});
});
