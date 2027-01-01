import { getReachableNodeNames } from '../src/common/get-runnable-nodes';
import { mapConnectionsByDestination } from '../src/common/map-connections-by-destination';
import {
	NodeConnectionTypes,
	type IConnections,
	type INode,
	type NodeConnectionType,
} from '../src/interfaces';

function node(name: string, type = 'action', disabled = false): INode {
	return { name, id: name, type, disabled, typeVersion: 1, position: [0, 0], parameters: {} };
}

function output(type: NodeConnectionType, ...names: string[]) {
	return { [type]: [names.map((name) => ({ node: name, type, index: 0 }))] };
}

const main = (...names: string[]) => output(NodeConnectionTypes.Main, ...names);

function reachable(nodes: INode[], connections: IConnections) {
	return getReachableNodeNames(
		nodes,
		connections,
		mapConnectionsByDestination(connections),
		(candidate) => candidate.type === 'trigger',
	);
}

describe('getReachableNodeNames', () => {
	it('follows all enabled triggers through disabled steps, joins and loops', () => {
		const nodes = [
			node('Start', 'trigger'),
			node('Second', 'trigger'),
			node('Off', 'trigger', true),
			node('Skip', 'action', true),
			node('A'),
			node('B'),
			node('End'),
			node('Only second'),
			node('Unused'),
		];
		const connections = {
			Start: main('Skip', 'B'),
			Skip: main('A'),
			Second: main('B', 'Only second'),
			A: main('End'),
			B: main('End'),
			End: main('A'),
			Off: main('Unused'),
		};

		expect(reachable(nodes, connections)).toEqual(
			new Set(['Start', 'Second', 'Skip', 'A', 'B', 'End', 'Only second']),
		);
	});

	it('includes nested tools without following their main outputs or other consumers', () => {
		const nodes = [
			node('Start', 'trigger'),
			node('Agent'),
			node('Tool'),
			node('Model'),
			node('Other agent'),
			node('Other output'),
		];
		const connections = {
			Start: main('Agent'),
			Tool: {
				...output(NodeConnectionTypes.AiTool, 'Agent', 'Other agent'),
				...main('Other output'),
			},
			Model: output(NodeConnectionTypes.AiLanguageModel, 'Tool'),
		};

		expect(reachable(nodes, connections)).toEqual(new Set(['Start', 'Agent', 'Tool', 'Model']));
	});

	it('accepts empty output slots and follows the other outputs', () => {
		const nodes = [node('Start', 'trigger'), node('End')];
		const connections = {
			Start: { main: [null, [{ node: 'End', type: NodeConnectionTypes.Main, index: 0 }]] },
		};

		expect(reachable(nodes, connections)).toEqual(new Set(['Start', 'End']));
	});

	it.each([{ outputs: null }, { outputs: ['x'] }])(
		'rejects invalid main outputs ($outputs)',
		({ outputs }) => {
			const connections = { Start: { main: outputs } } as unknown as IConnections;

			expect(() =>
				getReachableNodeNames([node('Start', 'trigger')], connections, {}, () => true),
			).toThrow();
		},
	);
});
