// @vitest-environment jsdom

import { DateTime } from 'luxon';

import * as Helpers from './helpers';
import {
	ERROR_CORPUS,
	HANDLED_CORPUS,
	RUNTIME_BAILOUT_CORPUS,
	TIME_CORPUS,
} from './native-evaluation-corpus';
import { createEmptyRunExecutionData, createRunExecutionData } from '../src';
import { Expression } from '../src/expression';
import {
	MAX_RESULT_LENGTH,
	MAX_STEPS,
	evaluateNatively,
} from '../src/expressions/native-evaluation';
import type { IExecuteData, INodeExecutionData } from '../src/interfaces';
import type { IRunExecutionData } from '../src/run-execution-data/run-execution-data';
import { IS_FRONTEND } from '../src/runtime-environment';
import { Workflow } from '../src/workflow';
import { WorkflowDataProxy } from '../src/workflow-data-proxy';

// The editor evaluates expression previews in the browser, where the data proxy
// takes its frontend branches.
vi.mock('../src/runtime-environment', () => ({ IS_FRONTEND: true }));

const PLACEHOLDER = '[filled at execution time]';

// The vm engine is Node-only: the editor selects quickjs or legacy.
const editorEngine = process.env.N8N_EXPRESSION_ENGINE;

describe.skipIf(editorEngine === 'vm')('Expression - native evaluation in the editor', () => {
	const sparse = new Array<number>(3);
	sparse[0] = 1;
	sparse[2] = 3;

	const item: INodeExecutionData = {
		pairedItem: { item: 0 },
		binary: {
			file: { data: 'aGVsbG8=', mimeType: 'text/plain', fileName: 'hello.txt', fileSize: '5 B' },
		},
		json: {
			item: {
				name: 'foo',
				count: 2,
				active: true,
				disabled: false,
				nothing: null,
				when: '2024-01-02T03:04:05.000Z',
				my_object: { addresses: { primary: '123 Main St' } },
				names: ['bar', 'baz'],
				mixed: ['a', 1],
				empty: [],
				sparse,
				manyZeros: new Array<number>(MAX_STEPS + 1).fill(0),
				filler: 'x'.repeat(Math.ceil(Math.cbrt(MAX_RESULT_LENGTH))),
				big: 'y'.repeat(20_000),
				bigger: 'y'.repeat(150_000),
				manyEmpty: new Array<string>(20_000).fill(''),
				manyBig: new Array<string>(2_000).fill('z'.repeat(1_000)),
				huge: 'h'.repeat(MAX_RESULT_LENGTH + 1),
				hugeArr: new Array<number>(MAX_RESULT_LENGTH + 1).fill(0),
				re: /o/g,
			} as never,
		},
	};

	const makeWorkflow = (pinData?: Record<string, INodeExecutionData[]>) =>
		new Workflow({
			id: '1',
			nodes: [
				{
					name: 'Source',
					typeVersion: 1,
					type: 'test.set',
					id: 'source-1',
					position: [0, 0],
					parameters: {},
				},
				{
					name: 'Current',
					typeVersion: 1,
					type: 'test.set',
					id: 'current-1',
					position: [100, 0],
					parameters: {
						value1: 'hello',
						value2: '={{ $json.item.name }}',
						value3: '={{ Object.keys($json.item.names) }}',
					},
				},
			],
			connections: {
				Source: { main: [[{ node: 'Current', type: 'main', index: 0 }]] },
			},
			active: false,
			nodeTypes: Helpers.NodeTypes(),
			pinData,
		});

	// The keys that resolveParameter in the editor adds to every preview.
	const additionalKeys = {
		$execution: {
			id: PLACEHOLDER,
			mode: 'test' as const,
			resumeUrl: PLACEHOLDER,
			resumeFormUrl: PLACEHOLDER,
		},
		$vars: { region: 'eu' },
		$executionId: PLACEHOLDER,
		$resumeWebhookUrl: PLACEHOLDER,
	};

	type EditorContext = {
		workflow: Workflow;
		runExecutionData: IRunExecutionData | null;
		items: INodeExecutionData[];
		nodeName: string;
		executeData: IExecuteData | undefined;
	};

	const inputFromSource = (workflow: Workflow, items: INodeExecutionData[]): IExecuteData => ({
		node: workflow.getNode('Current')!,
		data: { main: [items] },
		source: { main: [{ previousNode: 'Source' }] },
	});

	const withInputFromSource = (
		workflow: Workflow,
		runExecutionData: IRunExecutionData,
		items: INodeExecutionData[],
	): EditorContext => ({
		workflow,
		runExecutionData,
		items,
		nodeName: 'Current',
		executeData: inputFromSource(workflow, items),
	});

	// The two states of a preview: the user executed the workflow, or the
	// input comes from pinned data and nothing ran.
	const executed = (items: INodeExecutionData[]): EditorContext =>
		withInputFromSource(
			makeWorkflow(),
			createRunExecutionData({
				resultData: {
					runData: {
						Source: [
							{
								startTime: 0,
								executionTime: 0,
								executionIndex: 0,
								source: [],
								data: { main: [items] },
							},
						],
					},
				},
			}),
			items,
		);
	const pinnedOnly = (items: INodeExecutionData[]): EditorContext =>
		withInputFromSource(makeWorkflow({ Source: items }), createEmptyRunExecutionData(), items);

	// The parent node did not run and has no pinned data.
	const neverExecuted = (): EditorContext => ({
		workflow: makeWorkflow(),
		runExecutionData: createEmptyRunExecutionData(),
		items: [],
		nodeName: 'Current',
		executeData: { node: {}, data: {}, source: null } as IExecuteData,
	});

	// A credential field: resolveParameter evaluates it without a node.
	const credentialField = (): EditorContext => ({
		workflow: makeWorkflow(),
		runExecutionData: null,
		items: [],
		nodeName: '',
		executeData: undefined,
	});

	const CONTEXTS = [
		['executed', executed],
		['pinned only', pinnedOnly],
	] as const;

	beforeAll(async () => {
		if (editorEngine !== 'quickjs') return;
		// Start quickjs as initializeExpressionEngine in the editor does.
		await Expression.disposeExpressionEngine();
		await Expression.initExpressionEngine({
			engine: 'quickjs',
			bridgeTimeout: 5000,
			bridgeMemoryLimit: 128,
			poolSize: 1,
			maxCodeCacheSize: 1024,
			sharedCaller: true,
			lazyAcquire: true,
		});
	});

	afterEach(() => {
		Expression.setNativeEvaluation(false);
	});

	type Outcome = { value: unknown } | { errorClass: string; message: string };

	const evaluate = (expr: string, native: boolean, context: EditorContext): Outcome => {
		const { workflow, runExecutionData, items, nodeName, executeData } = context;
		Expression.setNativeEvaluation(native);
		try {
			const value = workflow.expression.getParameterValue(
				expr,
				runExecutionData,
				0,
				0,
				nodeName,
				items,
				'manual',
				additionalKeys,
				executeData,
				false,
				{},
				nodeName,
			);
			return { value };
		} catch (error) {
			return { errorClass: (error as Error).constructor.name, message: (error as Error).message };
		} finally {
			Expression.setNativeEvaluation(false);
		}
	};

	// Parity alone passes when native declines, so check which side answered.
	const isHandledNatively = (expr: string, context: EditorContext) => {
		const { workflow, runExecutionData, items, executeData } = context;
		const proxy = new WorkflowDataProxy(
			workflow,
			runExecutionData,
			0,
			0,
			'Current',
			items,
			workflow.getNode('Current')?.parameters ?? {},
			'manual',
			additionalKeys,
			executeData,
			-1,
			{},
			'Current',
		).getDataProxy();
		Expression.setNativeEvaluation(true);
		try {
			return evaluateNatively(expr.slice(1), proxy).handled;
		} finally {
			Expression.setNativeEvaluation(false);
		}
	};

	test('runs with the frontend branches and the editor engine', () => {
		expect(IS_FRONTEND).toBe(true);
		expect(Expression.getActiveImplementation()).toBe(editorEngine);
	});

	describe.each(CONTEXTS)('%s', (_, makeContext) => {
		const context = makeContext([item]);

		test.each(HANDLED_CORPUS)('%s', (expr) => {
			expect(isHandledNatively(expr, context)).toBe(true);
			expect(evaluate(expr, true, context)).toStrictEqual(evaluate(expr, false, context));
		});

		test.each(RUNTIME_BAILOUT_CORPUS)('%s', { timeout: 30_000 }, (expr) => {
			expect(isHandledNatively(expr, context)).toBe(false);
			expect(evaluate(expr, true, context)).toStrictEqual(evaluate(expr, false, context));
		});

		// Each side reads its own clock, so instants may differ by up to a minute.
		test.each(TIME_CORPUS)('%s', (expr) => {
			expect(isHandledNatively(expr, context)).toBe(true);
			const engine = evaluate(expr, false, context);
			const native = evaluate(expr, true, context);
			const asInstant = (outcome: Outcome) => {
				if (!('value' in outcome)) return null;
				const { value } = outcome;
				if (typeof value === 'number') return value;
				if (typeof value !== 'string') return null;
				const instant = DateTime.fromISO(value.replace(/^since /, ''));
				return instant.isValid ? instant.toMillis() : null;
			};
			const engineInstant = asInstant(engine);
			const nativeInstant = asInstant(native);
			if (engineInstant === null || nativeInstant === null) {
				expect(native).toStrictEqual(engine);
				return;
			}
			const tolerance = engineInstant > 1e11 ? 60_000 : engineInstant > 1e8 ? 60 : 0;
			expect(Math.abs(nativeInstant - engineInstant)).toBeLessThanOrEqual(tolerance);
		});
	});

	// No input items: the preview of a node whose parent has no data yet.
	describe.each(CONTEXTS)('%s, no input items', (_, makeContext) => {
		const context = makeContext([]);

		test.each(ERROR_CORPUS)('%s', (expr) => {
			expect(evaluate(expr, true, context)).toStrictEqual(evaluate(expr, false, context));
		});
	});

	// No input data to read: native and the engine must fail or answer alike.
	describe.each([
		['never executed, no pinned data', neverExecuted()],
		['credential field', credentialField()],
	] as const)('%s', (_, context) => {
		test.each([...HANDLED_CORPUS, ...RUNTIME_BAILOUT_CORPUS, ...ERROR_CORPUS])(
			'%s',
			{ timeout: 30_000 },
			(expr) => {
				expect(evaluate(expr, true, context)).toStrictEqual(evaluate(expr, false, context));
			},
		);
	});
});
