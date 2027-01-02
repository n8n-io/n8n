import type { CodeTaskRequest } from '@n8n/backend-services';
import { runTask, createTaskConsole } from '@n8n/code-runtime-js';
import { parseCodeTaskInput } from '@n8n/code-task-contract';
import {
	createRunExecutionData,
	type IExecuteFunctions,
	type INode,
	type INodeExecutionData,
	type INodeTypes,
	type IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { buildTaskInput, MAX_TASK_INPUT_BYTES } from '../task-builder';
import { TaskMetrics } from '../task-metrics';

const trigger: INode = {
	id: '1',
	name: 'Trigger',
	type: 'n8n-nodes-base.manualTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};
const code: INode = { ...trigger, id: '2', name: 'Code', type: 'n8n-nodes-base.code' };

function newRequest(
	settings: Record<string, unknown>,
	items: INodeExecutionData[] = [{ json: { a: 1 } }],
): CodeTaskRequest {
	const workflow = new Workflow({
		id: 'wf',
		name: 'My workflow',
		nodes: [trigger, code],
		connections: { Trigger: { main: [[{ node: 'Code', type: 'main', index: 0 }]] } },
		active: false,
		nodeTypes: mock<INodeTypes>(),
		staticData: { global: { cursor: 1 } },
	});
	const runExecutionData = createRunExecutionData({
		resultData: {
			runData: {
				Trigger: [
					{
						startTime: 0,
						executionTime: 1,
						executionIndex: 0,
						source: [],
						data: { main: [items] },
					},
				],
			},
		},
		executionData: {
			nodeExecutionStack: [{ node: code, data: { main: [items] }, source: null }],
		},
	});

	return {
		// `hooks` belongs to the engine, so the builder must drop it
		additionalData: {
			executionId: 'exec',
			restApiUrl: 'http://localhost:5678/rest',
			instanceBaseUrl: 'http://localhost:5678/',
			formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			webhookBaseUrl: 'http://localhost:5678/webhook',
			webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
			webhookTestBaseUrl: 'http://localhost:5678/webhook-test',
			variables: { color: 'red' },
			hooks: { secret: 'engine' },
		} as unknown as IWorkflowExecuteAdditionalData,
		taskType: 'javascript',
		settings: { workflowMode: 'manual', continueOnFail: false, ...settings },
		executeFunctions: mock<IExecuteFunctions>(),
		inputData: { main: [items] },
		node: code,
		workflow,
		runExecutionData,
		runIndex: 0,
		itemIndex: 0,
		activeNodeName: 'Code',
		connectionInputData: items,
		siblingParameters: {},
		mode: 'manual',
		envProviderState: { env: {}, isEnvAccessBlocked: true, isProcessAvailable: true },
		executeData: {
			node: code,
			data: { main: [items] },
			source: { main: [{ previousNode: 'Trigger' }] },
		},
	};
}

function parse(content: Buffer) {
	const parsed = parseCodeTaskInput(JSON.parse(content.toString()));
	if (!parsed.ok) throw parsed.error;
	return parsed.result;
}

describe('buildTaskInput', () => {
	it('builds a task input that the runtime accepts, with the data that the code can read', () => {
		const request = newRequest({ code: 'return items', nodeMode: 'runOnceForAllItems' });

		const input = parse(buildTaskInput('task-1', request));

		expect(input).toMatchObject({
			taskId: 'task-1',
			code: 'return items',
			nodeMode: 'runOnceForAllItems',
			data: {
				workflow: { id: 'wf', staticData: { global: { cursor: 1 } } },
				inputData: { main: [[{ json: { a: 1 } }]] },
				connectionInputSource: { main: [{ previousNode: 'Trigger' }] },
				contextNodeName: 'Code',
			},
		});
		expect(input.data.workflow.nodes.map((node) => node.name)).toEqual(['Trigger', 'Code']);
		expect(input.data.runExecutionData.resultData.runData).toEqual({});
		expect(input.data.runExecutionData.executionData?.nodeExecutionStack).toEqual([]);
		expect(input.data.additionalData).not.toHaveProperty('hooks');
	});

	it.each(["return $('Trigger').all()", 'return $prevNode.name'])(
		'keeps only the referenced runs and pins for %s',
		(code) => {
			const request = newRequest({ code, nodeMode: 'runOnceForAllItems' });
			const result = request.runExecutionData.resultData;
			result.runData.Other = result.runData.Trigger;
			const pins = { Trigger: [{ json: { id: 1 } }], Other: [{ json: { id: 2 } }] };
			result.pinData = pins;
			request.workflow.pinData = pins;
			request.envProviderState.env = { VALUE: 'unused' };
			const { data } = parse(buildTaskInput('task', request));
			expect(Object.keys(data.runExecutionData.resultData.runData)).toEqual(['Trigger']);
			expect(data.workflow.pinData).toEqual({ Trigger: pins.Trigger });
			expect(data.runExecutionData.resultData.pinData).toEqual({ Trigger: pins.Trigger });
			expect(data.envProviderState).toEqual({
				env: {},
				isEnvAccessBlocked: true,
				isProcessAvailable: true,
			});
			expect(data.inputData).toEqual({});
			expect(Object.keys(result.runData)).toEqual(['Trigger', 'Other']);
			expect(request.workflow.pinData.Other).toEqual([{ json: { id: 2 } }]);
		},
	);

	it.each([
		'return (',
		'return $(name).all()',
		'const lookup = $; return lookup(name)',
		"return $('Trigger').item",
	])('keeps all data for %s', (code) => {
		const request = newRequest({ code, nodeMode: 'runOnceForAllItems' });
		request.envProviderState.env = { VALUE: 'test' };
		const { data } = parse(buildTaskInput('task', request));
		expect(data.runExecutionData.resultData.runData.Trigger).toHaveLength(1);
		expect(data.inputData).toEqual(request.inputData);
		expect(data.envProviderState).toEqual(request.envProviderState);
	});

	it.each([
		{ code: "return $('Trigger').all(0, 1)", nodeMode: 'runOnceForAllItems' },
		{
			code: 'return [{json:{value:$env.VALUE, source:$prevNode.name}}]',
			nodeMode: 'runOnceForAllItems',
		},
		{ code: 'return {index:$itemIndex}', nodeMode: 'runOnceForEachItem' },
		{ code: 'return $json', nodeMode: 'runOnceForEachItem', chunk: { startIndex: 1, count: 1 } },
	])('matches the full task result for $code', async (settings) => {
		const request = newRequest(settings, [{ json: { id: 1 } }, { json: { id: 2 } }]);
		const { runData } = request.runExecutionData.resultData;
		runData.Trigger.push({ ...runData.Trigger[0], data: { main: [[{ json: { id: 3 } }]] } });
		request.envProviderState = {
			env: { VALUE: 'test' },
			isEnvAccessBlocked: false,
			isProcessAvailable: true,
		};
		const selected = parse(buildTaskInput('task', request));
		const full = {
			...selected,
			data: {
				...selected.data,
				runExecutionData: request.runExecutionData,
				envProviderState: request.envProviderState,
				inputData: settings.chunk ? { main: [[{ json: { id: 2 } }]] } : request.inputData,
			},
		};
		const expected = await runTask(full, createTaskConsole().console);
		expect(expected.ok).toBe(true);
		expect(await runTask(selected, createTaskConsole().console)).toEqual(expected);
	});

	it('sends only the items of the chunk', () => {
		const items = [1, 2, 3, 4].map((a) => ({ json: { a } }));
		const request = newRequest(
			{ code: 'return $json', nodeMode: 'runOnceForEachItem', chunk: { startIndex: 1, count: 2 } },
			items,
		);

		const input = parse(buildTaskInput('task-1', request));

		expect(input.chunk).toEqual({ startIndex: 1, count: 2 });
		expect(input.data.inputData.main).toEqual([[{ json: { a: 2 } }, { json: { a: 3 } }]]);
	});

	it('counts UTF-8 bytes at the limit and rejects one more byte', () => {
		const metrics = new TaskMetrics();
		const json = { text: 'é' };
		const request = newRequest({ code: 'return items', nodeMode: 'runOnceForAllItems' }, [
			{ json },
		]);
		const overhead = buildTaskInput('task', request).length;
		json.text += 'x'.repeat(MAX_TASK_INPUT_BYTES - overhead);
		expect(buildTaskInput('task', request)).toHaveLength(MAX_TASK_INPUT_BYTES);
		json.text += 'x';
		expect(() => buildTaskInput('task', request, metrics)).toThrow(
			'The input for node "Code" exceeds the 64 MiB sandbox limit (67,108,865 bytes).',
		);
		expect(metrics.finish({ outcome: 'user_error', errorCode: 'user_error' }).input).toEqual({
			fallbackReason: 'none',
			bytes: 67108865,
			rejected: true,
		});
	});

	it('does not count unrelated results against the limit', () => {
		const metrics = new TaskMetrics();
		const request = newRequest({ code: 'return []', nodeMode: 'runOnceForAllItems' }, [
			{ json: { text: 'x'.repeat(MAX_TASK_INPUT_BYTES) } },
		]);
		const content = buildTaskInput('task', request, metrics);
		expect(content.length).toBeLessThan(4096);
		expect(metrics.finish({ outcome: 'success' }).input).toEqual({
			fallbackReason: 'none',
			bytes: content.length,
			rejected: false,
		});
	});

	it('does not count a serialization stack overflow as a size rejection', () => {
		const metrics = new TaskMetrics();
		const error = new RangeError('Maximum call stack size exceeded');
		const request = newRequest({ code: 'return items', nodeMode: 'runOnceForAllItems' }, [
			{
				json: {
					toJSON() {
						throw error;
					},
				},
			},
		]);

		expect(() => buildTaskInput('task', request, metrics)).toThrow(error);
		expect(metrics.finish({ outcome: 'system_error', errorCode: 'other' }).input).toBeUndefined();
	});

	it('records a fallback even if serialization cannot produce a byte count', () => {
		const metrics = new TaskMetrics();
		const request = newRequest({ code: 'return (', nodeMode: 'runOnceForAllItems' }, [
			{
				json: {
					toJSON() {
						throw new RangeError('Invalid string length');
					},
				},
			},
		]);
		expect(() => buildTaskInput('task', request, metrics)).toThrow('64 MiB sandbox limit');
		expect(metrics.finish({ outcome: 'user_error', errorCode: 'user_error' }).input).toEqual({
			fallbackReason: 'parse_error',
			rejected: true,
		});
	});

	it('rejects a Python task', () => {
		const request = { ...newRequest({ code: 'return []' }), taskType: 'python' };

		expect(() => buildTaskInput('task-1', request)).toThrow(
			'The code sandbox cannot run python code yet',
		);
	});
});
