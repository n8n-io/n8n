import { NodeConnectionTypes } from '../interfaces';
import type { IConnections, NodeConnectionType } from '../interfaces';

type ConnectionFilter = NodeConnectionType | 'ALL' | 'ALL_NON_MAIN';

interface Expansion {
	name: string;
	children: Expansion[];
}

/** Keep connection types, outputs and targets in the order they appear in the workflow. */
function getTargets(connections: IConnections, name: string, filter: ConnectionFilter): string[] {
	// The `in` checks let reactive proxies track missing nodes and types.
	if (!(name in connections) || !Object.hasOwn(connections, name)) return [];

	const outputs = connections[name];
	const targets: string[] = [];
	const types = filter === 'ALL' || filter === 'ALL_NON_MAIN' ? Object.keys(outputs) : [filter];
	for (const type of types) {
		if (filter === 'ALL_NON_MAIN' && type === NodeConnectionTypes.Main) continue;
		if (!(type in outputs) || !Object.hasOwn(outputs, type)) continue;
		for (const group of outputs[type]) {
			group?.forEach(({ node }) => targets.push(node));
		}
	}
	return targets;
}

/**
 * Returns the names of all nodes reachable from `nodeName` by following the
 * given connection type, excluding `nodeName` itself. Each node appears once,
 * ordered deepest-descendant first. Cycles are safe — a node is never listed as
 * its own descendant.
 *
 * @param {NodeConnectionType} [connectionType='main'] a specific type, or 'ALL' / 'ALL_NON_MAIN'
 * @param {number} [depth=-1] how many hops to follow; -1 for unlimited
 */
export function getConnectedNodes(
	connections: IConnections,
	nodeName: string,
	connectionType: ConnectionFilter = NodeConnectionTypes.Main,
	depth = -1,
): string[] {
	if (depth === 0) return [];
	const targets = getTargets(connections, nodeName, connectionType);
	if (targets.length === 0) return [];

	// Visit branches in connection order. This determines which edges close a cycle.
	// Store only direct children so that each expansion takes space proportional to its edges.
	const root: Expansion = { name: nodeName, children: [] };
	const stack = [{ node: root, targets, next: 0, depth }];
	const path = new Set([nodeName]);
	const memo = new Map<string, Expansion>();
	while (stack.length > 0) {
		const frame = stack[stack.length - 1];
		if (frame.next === frame.targets.length) {
			path.delete(frame.node.name);
			stack.pop();
			continue;
		}

		const name = frame.targets[frame.next++];
		if (path.has(name)) continue;

		// Different paths to a shared node can leave different numbers of hops.
		const remaining = frame.depth === -1 ? -1 : frame.depth - 1;
		const key = depth === -1 ? name : `${remaining}:${name}`;
		const cached = memo.get(key);
		const child = cached ?? { name, children: [] };
		frame.node.children.push(child);
		if (cached) continue;

		memo.set(key, child);
		if (remaining === 0) continue;
		const nextTargets = getTargets(connections, name, connectionType);
		if (nextTargets.length === 0) continue;
		path.add(name);
		stack.push({ node: child, targets: nextTargets, next: 0, depth: remaining });
	}

	// Later branches take precedence. Visit them first and emit each node after its children.
	// When we reach a shared expansion again, we have already consumed its children.
	const ordered = new Set<string>();
	const pending = root.children;
	while (pending.length > 0) {
		const node = pending[pending.length - 1];
		const child = node.children.pop();
		if (child) {
			pending.push(child);
		} else {
			ordered.add(node.name);
			pending.pop();
		}
	}
	return [...ordered];
}
