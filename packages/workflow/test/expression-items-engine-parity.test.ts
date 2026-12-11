// @vitest-environment jsdom

import * as Helpers from './helpers';
import { createRunExecutionData } from '../src';
import { ExpressionError } from '../src/errors/expression.error';
import { Expression } from '../src/expression';
import { evaluateNatively } from '../src/expressions/native-evaluation';
import type { INode, INodeExecutionData } from '../src/interfaces';
import { Workflow } from '../src/workflow';
import { WorkflowDataProxy } from '../src/workflow-data-proxy';

// Engine-parity tests for `$items()` boundary behaviour.
//
// `$items()` was migrated to a typed-RPC under the VM engine in CAT-2982.
// This file pins the behaviour of edge-case `runIndex` values across both
// the legacy and VM engines so any divergence in how the runtime handles
// host-side errors fails exactly one project. See `vitest.config.ts` for
// the dual-engine setup.

describe('Expression — $items() boundary behaviour (engine parity)', () => {
	const workflow = new Workflow({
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
				parameters: {},
			},
		],
		connections: {
			Source: {
				main: [[{ node: 'Current', type: 'main', index: 0 }]],
			},
		},
		active: false,
		nodeTypes: Helpers.NodeTypes(),
	});
	const expression = workflow.expression;

	// Two runs of `Source` so `runIndex = -1` and `runIndex = 1` are valid.
	const runExecutionData = createRunExecutionData({
		resultData: {
			runData: {
				Source: [
					{
						startTime: 0,
						executionTime: 0,
						executionIndex: 0,
						source: [],
						data: { main: [[{ json: { id: 'run0' } }]] },
					},
					{
						startTime: 0,
						executionTime: 0,
						executionIndex: 1,
						source: [],
						data: { main: [[{ json: { id: 'run1' } }]] },
					},
				],
			},
		},
	});

	beforeAll(async () => {
		await expression.acquireIsolate();
	});
	afterAll(async () => {
		await expression.releaseIsolate();
	});

	const evaluate = (expr: string) =>
		expression.getParameterValue(
			expr,
			runExecutionData,
			0, // runIndex of the active node — irrelevant for these assertions
			0, // itemIndex
			'Current',
			[{ json: {} }],
			'manual',
			{},
		);

	it('$items("Source", 0, -1) returns the latest run (host -1 sentinel)', () => {
		expect(evaluate('={{ $items("Source", 0, -1)[0].json.id }}')).toBe('run1');
	});

	it('$items("Source", 0, 0) returns the explicitly-named first run', () => {
		expect(evaluate('={{ $items("Source", 0, 0)[0].json.id }}')).toBe('run0');
	});

	it('$items("Source", 0, 999) throws ExpressionError "Run X not found"', () => {
		// Host throws a structured ExpressionError when the runIndex is past
		// the known length. Both engines should surface this as-is.
		expect(() => evaluate('={{ $items("Source", 0, 999) }}')).toThrowError(ExpressionError);
	});

	it('$items("Source", 0, -2) returns undefined — host TypeError is swallowed by both engines', () => {
		// Host's `getNodeExecutionData` only special-cases -1; any other
		// negative runIndex skips the `length <= runIndex` bounds check
		// (because length > negative) and dereferences `runData[name][-2].data`,
		// which throws a plain TypeError. Both engines' E() handler swallows
		// non-ExpressionError throws, so the observable result is undefined.
		// If a future change makes the VM engine surface the TypeError as an
		// error (instead of undefined), this test fails on the vm-engine
		// project and the divergence is caught.
		expect(evaluate('={{ $items("Source", 0, -2) }}')).toBeUndefined();
	});
});

// `$items()` and `$items('Name')` are evaluated natively. Each case gives the
// same value or the same error with native evaluation on and off, on every
// engine.

describe('Expression - $items() with native evaluation (engine parity)', () => {
	const node = (name: string, executeOnce = false): INode => ({
		name,
		typeVersion: 1,
		type: 'test.set',
		id: name,
		position: [0, 0],
		parameters: {},
		executeOnce,
	});
	const workflow = new Workflow({
		id: '1',
		nodes: [
			node('Source'),
			node('Current'),
			node('Once', true),
			node('AfterOnce'),
			node('TwoRuns'),
			node('NullOutput'),
			node('Unexecuted'),
		],
		connections: {
			Source: { main: [[{ node: 'Current', type: 'main', index: 0 }]] },
			Once: { main: [[{ node: 'AfterOnce', type: 'main', index: 0 }]] },
		},
		active: false,
		nodeTypes: Helpers.NodeTypes(),
	});
	const expression = workflow.expression;

	const task = (main: Array<INodeExecutionData[] | null>) => ({
		startTime: 0,
		executionTime: 0,
		executionIndex: 0,
		source: [],
		data: { main },
	});
	const threeItems = (): INodeExecutionData[] => [
		{ json: { n: 1 } },
		{ json: { n: 2 } },
		{ json: { n: 3 } },
	];

	interface Scenario {
		items: INodeExecutionData[];
		activeNode: string;
		/** Null when the execution has no source for the active node. */
		previousNode: string | null;
		hasRunData: boolean;
	}
	const afterSource = (overrides: Partial<Scenario> = {}): Scenario => ({
		items: threeItems(),
		activeNode: 'Current',
		previousNode: 'Source',
		hasRunData: true,
		...overrides,
	});

	const proxyArguments = ({ items, activeNode, previousNode, hasRunData }: Scenario) => {
		const runExecutionData = hasRunData
			? createRunExecutionData({
					resultData: {
						runData: {
							Source: [task([items])],
							Once: [task([items])],
							TwoRuns: [task([[{ json: { id: 'run0' } }]]), task([[{ json: { id: 'run1' } }]])],
							NullOutput: [task([null])],
						},
					},
				})
			: null;
		const executeData =
			previousNode === null
				? undefined
				: {
						node: workflow.getNode(activeNode)!,
						data: { main: [items] },
						source: { main: [{ previousNode }] },
					};

		return { runExecutionData, executeData };
	};

	const evaluate = (expr: string, scenario: Scenario, native: boolean) => {
		const { runExecutionData, executeData } = proxyArguments(scenario);
		Expression.setNativeEvaluation(native);
		try {
			return expression.getParameterValue(
				expr,
				runExecutionData,
				0,
				0,
				scenario.activeNode,
				scenario.items,
				'manual',
				{},
				executeData,
			);
		} finally {
			Expression.setNativeEvaluation(false);
		}
	};

	/** Whether native evaluation gives the result itself, with no hand-off to the engine. */
	const staysNative = (expr: string, scenario: Scenario) => {
		const { runExecutionData, executeData } = proxyArguments(scenario);
		const proxy = new WorkflowDataProxy(
			workflow,
			runExecutionData,
			0,
			0,
			scenario.activeNode,
			scenario.items,
			{},
			'manual',
			{},
			executeData,
		).getDataProxy();
		try {
			return evaluateNatively(expr.slice(1), proxy).handled;
		} catch {
			return true;
		}
	};

	beforeAll(async () => {
		await expression.acquireIsolate();
	});
	afterAll(async () => {
		await expression.releaseIsolate();
	});

	it.each<[string, string, Scenario, unknown]>([
		['the item count', '={{ $items().length }}', afterSource(), 3],
		['one field of one item', '={{ $items()[1].json.n }}', afterSource(), 2],
		['an index past the end', '={{ $items()[9] }}', afterSource(), undefined],
		['a field of every item', '={{ $items().map(i => i.json.n) }}', afterSource(), [1, 2, 3]],
		['a filtered count', '={{ $items().filter(i => i.json.n > 1).length }}', afterSource(), 2],
		['a count inside text', '=n: {{ $items().length }}', afterSource(), 'n: 3'],
		['every item', '={{ $items() }}', afterSource(), threeItems()],
		['the items of a named node', "={{ $items('Source').length }}", afterSource(), 3],
		['a double-quoted node name', '={{ $items("Source")[2].json.n }}', afterSource(), 3],
		['the last run of a named node', "={{ $items('TwoRuns')[0].json.id }}", afterSource(), 'run1'],
		['no input items', '={{ $items().length }}', afterSource({ items: [] }), 0],
		[
			'one item when the previous node executes once',
			'={{ $items().length }}',
			afterSource({ activeNode: 'AfterOnce', previousNode: 'Once' }),
			1,
		],
		// The host fails with a TypeError, which every engine swallows.
		['no previous node', '={{ $items().length }}', afterSource({ previousNode: null }), undefined],
		[
			'input items without run data',
			'={{ $items().length }}',
			afterSource({ hasRunData: false }),
			3,
		],
	])('reads %s', (_name, expr, scenario, expected) => {
		expect(staysNative(expr, scenario)).toBe(true);
		expect(evaluate(expr, scenario, true)).toStrictEqual(expected);
		expect(evaluate(expr, scenario, false)).toStrictEqual(expected);
	});

	it.each<[string, string, Scenario, string]>([
		[
			'a node that does not exist',
			"={{ $items('Missing').length }}",
			afterSource(),
			"Referenced node doesn't exist",
		],
		[
			'a node that did not run',
			"={{ $items('Unexecuted').length }}",
			afterSource(),
			"Node 'Unexecuted' hasn't been executed",
		],
		[
			'a node with no main output',
			"={{ $items('NullOutput').length }}",
			afterSource(),
			'No data found from `main` input',
		],
		[
			'a named node without run data',
			"={{ $items('Source').length }}",
			afterSource({ hasRunData: false }),
			"The workflow hasn't been executed yet, so you can't reference any output data",
		],
	])('throws for %s', (_name, expr, scenario, message) => {
		expect(staysNative(expr, scenario)).toBe(true);
		for (const native of [true, false]) {
			const evaluation = () => evaluate(expr, scenario, native);
			expect(evaluation).toThrowError(ExpressionError);
			expect(evaluation).toThrowError(message);
		}
	});

	it('gives a copy of the items, never the input array', () => {
		const scenario = afterSource();
		const [first] = scenario.items;

		const all = evaluate('={{ $items() }}', scenario, true);
		const one = evaluate('={{ $items()[0] }}', scenario, true);

		expect(all).not.toBe(scenario.items);
		expect(one).toStrictEqual({ json: { n: 1 } });
		expect(one).not.toBe(first);
	});
});
