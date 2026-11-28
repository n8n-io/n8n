import { NodeConnectionTypes } from '../interfaces';
import type { IConnections, NodeConnectionType } from '../interfaces';

export interface StronglyConnectedComponentsOptions {
	/**
	 * Connection type to follow, or `'ALL'` / `'ALL_NON_MAIN'`.
	 * @default 'ALL'
	 */
	connectionType?: NodeConnectionType | 'ALL' | 'ALL_NON_MAIN';

	/**
	 * When `true`, return only components that contain a cycle (more than one
	 * node, or a single node with a self-loop).
	 * @default false
	 */
	cyclicOnly?: boolean;
}

function getOutgoingTargets(
	connectionsBySourceNode: IConnections,
	nodeName: string,
	connectionType: NodeConnectionType | 'ALL' | 'ALL_NON_MAIN',
): string[] {
	// Check `in` before `Object.hasOwn` so reactive proxies (such as Vue's) track
	// missing keys. `Object.hasOwn` still ignores inherited prototype keys.
	if (!(nodeName in connectionsBySourceNode) || !Object.hasOwn(connectionsBySourceNode, nodeName)) {
		return [];
	}

	const nodeConnections = connectionsBySourceNode[nodeName];
	if (!nodeConnections) {
		return [];
	}

	const targets: string[] = [];

	const collectType = (type: string) => {
		if (!(type in nodeConnections) || !Object.hasOwn(nodeConnections, type)) {
			return;
		}
		for (const group of nodeConnections[type] ?? []) {
			for (const connection of group ?? []) {
				targets.push(connection.node);
			}
		}
	};

	if (connectionType === 'ALL') {
		for (const type of Object.keys(nodeConnections)) {
			collectType(type);
		}
	} else if (connectionType === 'ALL_NON_MAIN') {
		for (const type of Object.keys(nodeConnections)) {
			if (type !== NodeConnectionTypes.Main) {
				collectType(type);
			}
		}
	} else {
		collectType(connectionType);
	}

	return targets;
}

/**
 * Returns the strongly connected components of a directed node graph using
 * Tarjan's algorithm.
 *
 * A strongly connected component is a maximal set of nodes where each node can
 * reach every other node in the set. Components never overlap. Only nodes
 * present in `nodeNames` are traversed and returned.
 *
 * By default, the result includes single-node components without self-loops.
 * Set `cyclicOnly: true` to return only components that form a cycle.
 */
export function getStronglyConnectedComponents(
	nodeNames: Iterable<string>,
	connectionsBySourceNode: IConnections,
	options: StronglyConnectedComponentsOptions = {},
): Array<Set<string>> {
	const { connectionType = 'ALL', cyclicOnly = false } = options;

	const nodeSet = new Set(nodeNames);
	let nextIndex = 0;
	const indexByNode = new Map<string, number>();
	const onStack = new Set<string>();
	const stack: string[] = [];
	const components: Array<Set<string>> = [];

	function strongConnect(nodeName: string): number {
		const index = nextIndex++;
		let lowLink = index;
		indexByNode.set(nodeName, index);
		const stackIndex = stack.length;
		stack.push(nodeName);
		onStack.add(nodeName);

		let hasSelfLoop = false;

		for (const next of getOutgoingTargets(connectionsBySourceNode, nodeName, connectionType)) {
			if (!nodeSet.has(next)) {
				continue;
			}

			if (next === nodeName) {
				hasSelfLoop = true;
			}

			const nextIndexValue = indexByNode.get(next);
			if (nextIndexValue === undefined) {
				lowLink = Math.min(lowLink, strongConnect(next));
			} else if (onStack.has(next)) {
				lowLink = Math.min(lowLink, nextIndexValue);
			}
		}

		if (lowLink === index) {
			const component = new Set<string>();
			for (const member of stack.splice(stackIndex)) {
				onStack.delete(member);
				component.add(member);
			}

			if (!cyclicOnly || component.size > 1 || hasSelfLoop) {
				components.push(component);
			}
		}

		return lowLink;
	}

	for (const nodeName of nodeSet) {
		if (!indexByNode.has(nodeName)) {
			strongConnect(nodeName);
		}
	}

	return components;
}
