import { connectionsFromMap, diamondChain } from './graph/graph-fixtures';
import { getStronglyConnectedComponents } from '../src/common/get-strongly-connected-components';
import type { IConnections } from '../src/interfaces';
import { NodeConnectionTypes } from '../src/interfaces';

const Main = NodeConnectionTypes.Main;
const AiTool = NodeConnectionTypes.AiTool;
const AiMemory = NodeConnectionTypes.AiMemory;

describe('getStronglyConnectedComponents', () => {
	it('should return an empty list for an empty graph', () => {
		expect(getStronglyConnectedComponents([], {})).toEqual([]);
		expect(getStronglyConnectedComponents([], {}, { cyclicOnly: true })).toEqual([]);
	});

	it('should return singleton components for isolated nodes by default', () => {
		const result = getStronglyConnectedComponents(['A', 'B', 'C'], {});

		expect(result).toHaveLength(3);
		expect(result).toContainEqual(new Set(['A']));
		expect(result).toContainEqual(new Set(['B']));
		expect(result).toContainEqual(new Set(['C']));
	});

	it('should return an empty list for acyclic graphs when cyclicOnly is true', () => {
		const connections = connectionsFromMap({
			A: ['B', 'C'],
			B: ['D'],
			C: ['D'],
		});

		const allComponents = getStronglyConnectedComponents(['A', 'B', 'C', 'D'], connections);
		expect(allComponents).toHaveLength(4);
		expect(allComponents).toContainEqual(new Set(['A']));
		expect(allComponents).toContainEqual(new Set(['B']));
		expect(allComponents).toContainEqual(new Set(['C']));
		expect(allComponents).toContainEqual(new Set(['D']));

		const cyclicComponents = getStronglyConnectedComponents(['A', 'B', 'C', 'D'], connections, {
			cyclicOnly: true,
		});
		expect(cyclicComponents).toEqual([]);
	});

	it('should find a single cycle with upstream and downstream branches', () => {
		const connections = connectionsFromMap({
			trigger: ['loop'],
			loop: ['inLoop', 'afterLoop'],
			inLoop: ['loop'],
		});

		const allComponents = getStronglyConnectedComponents(
			['trigger', 'loop', 'inLoop', 'afterLoop'],
			connections,
		);
		expect(allComponents).toHaveLength(3);
		expect(allComponents).toContainEqual(new Set(['trigger']));
		expect(allComponents).toContainEqual(new Set(['loop', 'inLoop']));
		expect(allComponents).toContainEqual(new Set(['afterLoop']));

		const cyclicComponents = getStronglyConnectedComponents(
			['trigger', 'loop', 'inLoop', 'afterLoop'],
			connections,
			{ cyclicOnly: true },
		);
		expect(cyclicComponents).toEqual([new Set(['loop', 'inLoop'])]);
	});

	it('should find multiple disjoint and connected cycles', () => {
		const connections = connectionsFromMap({
			node1: ['node2'],
			node2: ['node4'],
			node4: ['node3'],
			node3: ['node2', 'node5'],
			node5: ['node6'],
			node6: ['node5'],
		});

		const nodes = ['node1', 'node2', 'node3', 'node4', 'node5', 'node6'];
		const allComponents = getStronglyConnectedComponents(nodes, connections);
		expect(allComponents).toHaveLength(3);
		expect(allComponents).toContainEqual(new Set(['node1']));
		expect(allComponents).toContainEqual(new Set(['node2', 'node3', 'node4']));
		expect(allComponents).toContainEqual(new Set(['node5', 'node6']));

		const cyclicComponents = getStronglyConnectedComponents(nodes, connections, {
			cyclicOnly: true,
		});
		expect(cyclicComponents).toHaveLength(2);
		expect(cyclicComponents).toContainEqual(new Set(['node2', 'node3', 'node4']));
		expect(cyclicComponents).toContainEqual(new Set(['node5', 'node6']));
	});

	it('should merge overlapping cycles into a single strongly connected component', () => {
		// Inner cycle B <-> C nested inside outer cycle A -> B -> A.
		// Visiting B -> C before B -> A exercises Tarjan stack popping when a
		// member's lowLink differs from the component root's index.
		const connections = connectionsFromMap({
			A: ['B'],
			B: ['C', 'A'],
			C: ['B'],
		});

		const result = getStronglyConnectedComponents(['A', 'B', 'C'], connections);
		expect(result).toEqual([new Set(['A', 'B', 'C'])]);
	});

	it('should keep self-loops when cyclicOnly is true and exclude plain singletons', () => {
		const connections = connectionsFromMap({
			trigger: ['selfLoop'],
			selfLoop: ['selfLoop', 'after'],
		});

		const allComponents = getStronglyConnectedComponents(
			['trigger', 'selfLoop', 'after'],
			connections,
		);
		expect(allComponents).toHaveLength(3);
		expect(allComponents).toContainEqual(new Set(['trigger']));
		expect(allComponents).toContainEqual(new Set(['selfLoop']));
		expect(allComponents).toContainEqual(new Set(['after']));

		const cyclicComponents = getStronglyConnectedComponents(
			['trigger', 'selfLoop', 'after'],
			connections,
			{ cyclicOnly: true },
		);
		expect(cyclicComponents).toEqual([new Set(['selfLoop'])]);
	});

	it('should traverse connections across multiple output indexes, null slots, and sparse arrays', () => {
		const sparseOutputs: IConnections['A'][typeof Main] = [];
		sparseOutputs[1] = [{ node: 'B', type: Main, index: 0 }];

		const connections: IConnections = {
			A: {
				[Main]: sparseOutputs,
			},
			B: {
				[Main]: [null, [{ node: 'A', type: Main, index: 0 }]],
			},
		};

		const result = getStronglyConnectedComponents(['A', 'B'], connections, {
			connectionType: Main,
			cyclicOnly: true,
		});
		expect(result).toEqual([new Set(['A', 'B'])]);
	});

	describe('connectionType filtering', () => {
		const mixedConnections: IConnections = {
			A: {
				[Main]: [[{ node: 'B', type: Main, index: 0 }]],
			},
			B: {
				[AiTool]: [[{ node: 'A', type: AiTool, index: 0 }]],
				[AiMemory]: [[{ node: 'C', type: AiMemory, index: 0 }]],
			},
			C: {
				[AiTool]: [[{ node: 'B', type: AiTool, index: 0 }]],
			},
		};

		it('should follow all connection types by default', () => {
			const result = getStronglyConnectedComponents(['A', 'B', 'C'], mixedConnections);
			expect(result).toEqual([new Set(['A', 'B', 'C'])]);
		});

		it('should follow only Main connections when connectionType is Main', () => {
			const result = getStronglyConnectedComponents(['A', 'B', 'C'], mixedConnections, {
				connectionType: Main,
				cyclicOnly: true,
			});
			expect(result).toEqual([]);
		});

		it('should follow all non-Main connections when connectionType is ALL_NON_MAIN', () => {
			const result = getStronglyConnectedComponents(['A', 'B', 'C'], mixedConnections, {
				connectionType: 'ALL_NON_MAIN',
				cyclicOnly: true,
			});
			expect(result).toEqual([new Set(['B', 'C'])]);
		});

		it('should follow only the specified non-Main connection type', () => {
			const result = getStronglyConnectedComponents(['A', 'B', 'C'], mixedConnections, {
				connectionType: AiTool,
				cyclicOnly: true,
			});
			expect(result).toEqual([]);
		});
	});

	it('should ignore edges pointing to nodes outside nodeNames', () => {
		const connections = connectionsFromMap({
			A: ['B', 'ghost'],
			B: ['ghost'],
			ghost: ['A'],
		});

		const result = getStronglyConnectedComponents(['A', 'B'], connections);
		expect(result).toHaveLength(2);
		expect(result).toContainEqual(new Set(['A']));
		expect(result).toContainEqual(new Set(['B']));
	});

	it('should accept non-array iterables and deduplicate node names', () => {
		const connections = connectionsFromMap({
			A: ['B'],
			B: ['A'],
		});

		const nodeMap = new Map([
			['A', 1],
			['B', 2],
		]);
		expect(getStronglyConnectedComponents(nodeMap.keys(), connections)).toEqual([
			new Set(['A', 'B']),
		]);
		expect(getStronglyConnectedComponents(['A', 'B', 'A'], connections)).toEqual([
			new Set(['A', 'B']),
		]);
	});

	it('should safely handle node names that match Object.prototype properties', () => {
		const connections: IConnections = Object.create(null);
		connections['__proto__'] = {
			[Main]: [[{ node: 'constructor', type: Main, index: 0 }]],
		};
		connections['constructor'] = {
			[Main]: [[{ node: 'toString', type: Main, index: 0 }]],
		};
		connections['toString'] = {
			[Main]: [[{ node: '__proto__', type: Main, index: 0 }]],
		};

		const result = getStronglyConnectedComponents(
			['__proto__', 'constructor', 'toString', 'hasOwnProperty'],
			connections,
		);
		expect(result).toHaveLength(2);
		expect(result).toContainEqual(new Set(['__proto__', 'constructor', 'toString']));
		expect(result).toContainEqual(new Set(['hasOwnProperty']));
	});

	it('should invoke the Proxy `has` trap for absent source-node and connection-type keys', () => {
		const checkedSourceKeys: PropertyKey[] = [];
		const checkedTypeKeys: PropertyKey[] = [];

		const nodeAConnections = new Proxy(
			{
				[AiTool]: [[{ node: 'B', type: AiTool, index: 0 }]],
			},
			{
				has(target, key) {
					checkedTypeKeys.push(key);
					return Reflect.has(target, key);
				},
			},
		);

		const connections = new Proxy<IConnections>(
			{
				A: nodeAConnections,
			},
			{
				has(target, key) {
					checkedSourceKeys.push(key);
					return Reflect.has(target, key);
				},
			},
		);

		const result = getStronglyConnectedComponents(['A', 'B', 'toString'], connections, {
			connectionType: Main,
			cyclicOnly: true,
		});

		expect(result).toEqual([]);
		expect(checkedSourceKeys).toEqual(expect.arrayContaining(['A', 'B', 'toString']));
		expect(checkedTypeKeys).toContain(Main);
	});

	it('should handle large diamond chains in linear time', () => {
		const diamonds = 30;
		const connections = diamondChain(diamonds);
		const nodeNames = ['start'];
		for (let i = 0; i < diamonds; i++) {
			nodeNames.push(`a${i}`, `b${i}`, `m${i}`);
		}

		const cyclic = getStronglyConnectedComponents(nodeNames, connections, {
			connectionType: Main,
			cyclicOnly: true,
		});
		expect(cyclic).toEqual([]);

		const all = getStronglyConnectedComponents(nodeNames, connections, {
			connectionType: Main,
		});
		expect(all).toHaveLength(nodeNames.length);
	});
});
