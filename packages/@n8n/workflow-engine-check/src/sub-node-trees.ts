import { NodeConnectionTypes, type IConnection, type INode } from 'n8n-workflow';

import type { EngineV2EligibilityWorkflow } from './types';

/** A sub-node and the node it connects to, over a connection other than `main`. */
export interface SubNodeLink {
	subNode: INode;
	parent: INode;
	connectionType: string;
}

export type SubNodeTreeProblem =
	/** The connection has a type other than the key it is stored under. */
	| { kind: 'type-mismatch'; subNode: INode }
	/** The sub-node is also an ancestor of its parent. `cycle` holds the names in order. */
	| { kind: 'cycle'; subNode: INode; cycle: string[] };

export interface SubNodeTrees {
	links: SubNodeLink[];
	problems: SubNodeTreeProblem[];
}

interface IncomingConnection {
	sourceName: string;
	key: string;
	connection: IConnection;
}

/**
 * Reads the sub-node trees of the given root nodes, recursively, like `SubNodeTrees` in
 * `V1WorkflowConverter`. It skips disabled sub-nodes. Where the converter throws, this
 * records a problem and does not go into that sub-node, so the rules can report every
 * problem.
 */
export function readSubNodeTrees(
	workflow: EngineV2EligibilityWorkflow,
	roots: INode[],
): SubNodeTrees {
	const nodesByName = new Map(workflow.nodes.map((node) => [node.name, node]));
	const incomingByTarget = new Map<string, IncomingConnection[]>();
	for (const [sourceName, connectionsByType] of Object.entries(workflow.connections)) {
		for (const [key, outputSlots] of Object.entries(connectionsByType)) {
			for (const connection of outputSlots.flat()) {
				if (!connection) continue;
				if (key === NodeConnectionTypes.Main && connection.type === NodeConnectionTypes.Main) {
					continue;
				}
				const incoming = incomingByTarget.get(connection.node) ?? [];
				incoming.push({ sourceName, key, connection });
				incomingByTarget.set(connection.node, incoming);
			}
		}
	}

	const links: SubNodeLink[] = [];
	const problems: SubNodeTreeProblem[] = [];
	const read = new Set<string>();

	const readSubNodes = (parent: INode, ancestors: string[]) => {
		if (read.has(parent.name)) return;
		const path = [...ancestors, parent.name];

		for (const { sourceName, key, connection } of incomingByTarget.get(parent.name) ?? []) {
			const subNode = nodesByName.get(sourceName);
			if (subNode === undefined || subNode.disabled === true) continue;

			if (connection.type !== key) {
				problems.push({ kind: 'type-mismatch', subNode });
				continue;
			}
			if (path.includes(subNode.name)) {
				problems.push({ kind: 'cycle', subNode, cycle: path.slice(path.indexOf(subNode.name)) });
				continue;
			}

			links.push({ subNode, parent, connectionType: connection.type });
			readSubNodes(subNode, path);
		}

		read.add(parent.name);
	};

	for (const root of roots) readSubNodes(root, []);
	return { links, problems };
}
