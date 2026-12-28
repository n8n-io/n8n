import {
	CODE_TASK_CONTRACT_VERSION,
	type CodeTaskChunk,
	type CodeTaskData,
	type CodeTaskInput,
} from '@n8n/code-task-contract';

import { runTask } from '../run-task';
import { createTaskConsole } from '../task-console';
import { newTaskData } from './fixtures';

const items = [{ json: { a: 1 } }, { json: { a: 2 } }, { json: { a: 3 } }];

async function run(
	nodeMode: CodeTaskInput['nodeMode'],
	code: string,
	options: {
		continueOnFail?: boolean;
		chunk?: CodeTaskChunk;
		data?: CodeTaskData;
		additionalProperties?: CodeTaskInput['additionalProperties'];
	} = {},
) {
	const { chunk } = options;
	// n8n sends only the items of the chunk
	const inputItems = chunk ? items.slice(chunk.startIndex, chunk.startIndex + chunk.count) : items;
	const input: CodeTaskInput = {
		version: CODE_TASK_CONTRACT_VERSION,
		taskId: 'task',
		language: 'javascript',
		code,
		nodeMode,
		continueOnFail: options.continueOnFail ?? false,
		chunk,
		data: options.data ?? newTaskData(inputItems),
		additionalProperties: options.additionalProperties,
	};

	return await runTask(input, createTaskConsole().console);
}

describe('runTask', () => {
	it('returns all items from the named node', async () => {
		const result = await run('runOnceForAllItems', "return $('Trigger').all()");

		expect(result).toEqual({ ok: true, result: items });
	});

	it('runs once for all items', async () => {
		const result = await run('runOnceForAllItems', 'return items.map((item) => item.json.a)');

		expect(result).toEqual({ ok: true, result: [1, 2, 3] });
	});

	it('runs once for each item in the chunk and pairs each output item with its input item', async () => {
		const result = await run(
			'runOnceForEachItem',
			'if ($json.a === 3) return null; return { json: { b: item.json.a } }',
			{ chunk: { startIndex: 1, count: 2 } },
		);

		expect(result).toEqual({ ok: true, result: [{ json: { b: 2 }, pairedItem: { item: 1 } }] });
	});

	it('returns the user error with the line of the user code', async () => {
		const result = await run(
			'runOnceForAllItems',
			"const a = 1;\nthrow new TypeError('Bad value')",
		);

		expect(result).toMatchObject({
			ok: false,
			error: { message: 'Bad value [line 2]', description: 'TypeError', lineNumber: 2 },
		});
	});

	it('puts the error message in the output item of a failed item on continue on fail', async () => {
		const result = await run(
			'runOnceForEachItem',
			"if ($json.a === 2) throw new Error('Bad item'); return item",
			{ continueOnFail: true },
		);

		expect(result).toMatchObject({
			ok: true,
			result: [
				{ json: { a: 1 }, pairedItem: { item: 0 } },
				{ json: { error: 'Bad item [line 1]' }, pairedItem: { item: 1 } },
				{ json: { a: 3 }, pairedItem: { item: 2 } },
			],
		});
	});

	describe('data proxy helpers', () => {
		const fullData = newTaskData(items);
		const { runExecutionData } = fullData;
		// n8n removes the node results that the code does not need
		const withoutRunData: CodeTaskData = {
			...fullData,
			runExecutionData: {
				...runExecutionData,
				resultData: { ...runExecutionData.resultData, runData: {} },
			},
		};

		describe.each([
			{ nodeMode: 'runOnceForAllItems', dataName: 'full', data: fullData },
			{
				nodeMode: 'runOnceForAllItems',
				dataName: 'filtered',
				data: { ...withoutRunData, inputData: {} },
			},
			{ nodeMode: 'runOnceForEachItem', dataName: 'full', data: fullData },
			// A task that runs for each item always gets its input
			{ nodeMode: 'runOnceForEachItem', dataName: 'filtered', data: withoutRunData },
		] as const)('in $nodeMode with $dataName data', ({ nodeMode, data }) => {
			it('requires a node name in $()', async () => {
				const result = await run(nodeMode, 'return $().all()', { data });

				expect(result).toMatchObject({
					ok: false,
					error: { message: "Specify a node name in $(), for example $('Edit Fields').all()" },
				});
			});

			it.each([
				['$fromAI', "return { value: $fromAI('a') }"],
				['$fromAi', "return { value: $fromAi('a') }"],
				['$fromai', "return { value: $fromai('a') }"],
				['$fromAI', "return { value: $item(0).$fromAI('a') }"],
				['$tool', 'return { value: $tool }'],
				['$tool', 'return { value: $tool.name }'],
				['$tool', 'return { value: globalThis.$tool }'],
				['$tool', 'return { value: $item(0).$tool }'],
			])('rejects %s in `%s`', async (helper, code) => {
				const result = await run(nodeMode, code, { data });

				expect(result).toMatchObject({
					ok: false,
					error: { message: `"${helper}" is not supported in the Code node` },
				});
			});
		});

		describe('in the Code Tool', () => {
			const options = {
				data: {
					...fullData,
					node: { ...fullData.node, type: '@n8n/n8n-nodes-langchain.toolCode' },
				},
				additionalProperties: { query: 'hello' },
			};

			it.each([
				['$fromAI', "return $fromAI('query')"],
				['$fromAI', "return $item(0).$fromAI('query')"],
				['$tool', 'return $tool.name'],
				['$tool', 'return $item(0).$tool'],
			])('rejects %s in `%s` and names the alternative', async (helper, code) => {
				const result = await run('runOnceForAllItems', code, options);

				expect(result).toMatchObject({
					ok: false,
					error: {
						message: `"${helper}" is not supported in the Code Tool. Use "query" to read the tool input`,
					},
				});
			});

			it('requires a node name in $()', async () => {
				const result = await run('runOnceForAllItems', 'return $().all()', options);

				expect(result).toMatchObject({
					ok: false,
					error: { message: "Specify a node name in $(), for example $('Edit Fields').all()" },
				});
			});

			it('keeps the tool input in query', async () => {
				const result = await run('runOnceForAllItems', 'return query.toUpperCase()', options);

				expect(result).toEqual({ ok: true, result: 'HELLO' });
			});
		});

		it('keeps the other data of $item', async () => {
			const result = await run(
				'runOnceForAllItems',
				'return [$item(1).$json.a, $item(0).$item(2).$json.a]',
			);

			expect(result).toEqual({ ok: true, result: [2, 3] });
		});

		it('does not reject code that lists the globals', async () => {
			const result = await run('runOnceForAllItems', 'return { ...globalThis }.$json.a');

			expect(result).toEqual({ ok: true, result: 1 });
		});

		it.each(["$fromAI('a')", '$().first().json.a'])(
			'still resolves %s in a node parameter',
			async (expression) => {
				const node = { ...fullData.node, parameters: { value: `={{ ${expression} }}` } };
				const [trigger] = fullData.workflow.nodes;

				const result = await run('runOnceForAllItems', 'return $parameter.value', {
					data: {
						...fullData,
						node,
						workflow: { ...fullData.workflow, nodes: [trigger, node] },
					},
				});

				expect(result).toEqual({ ok: true, result: 1 });
			},
		);
	});
});
