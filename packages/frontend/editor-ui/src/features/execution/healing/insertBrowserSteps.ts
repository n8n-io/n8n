import { BROWSER_NODE_TYPE, NodeConnectionTypes, NodeHelpers } from 'n8n-workflow';
import type { IConnection, INodeParameters } from 'n8n-workflow';
import type { INodeUi } from '@/Interface';
import {
	AddConnectionCommand,
	AddNodeCommand,
	MoveNodeCommand,
	RemoveConnectionCommand,
} from '@/app/models/history';
import { useHistoryStore } from '@/app/stores/history.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { PUSH_NODES_OFFSET } from '@/app/utils/nodeViewUtils';
import { assignNodeId } from '@/app/utils/nodes/nodeTransforms';

const main = NodeConnectionTypes.Main;

/** The one node that connects into the node's main input, or `undefined` when not exactly one. */
export function singleMainParent(
	documentStore: WorkflowDocumentStore,
	nodeName: string,
): INodeUi | undefined {
	const sources = (documentStore.incomingConnectionsByNodeName(nodeName)[main] ?? [])
		.flatMap((connections) => connections ?? [])
		.map((connection) => connection.node);
	const unique = [...new Set(sources)];
	return unique.length === 1 ? (documentStore.getNodeByName(unique[0]) ?? undefined) : undefined;
}

/** Whether the node is a Browser click on the same element as the parameters. */
export function isSameBrowserClick(node: INodeUi, parameters: Record<string, string>): boolean {
	return (
		node.type === BROWSER_NODE_TYPE &&
		node.parameters.operation === 'click' &&
		(node.parameters.targetRole ?? '') === parameters.targetRole &&
		(node.parameters.targetName ?? '') === parameters.targetName
	);
}

function uniqueName(documentStore: WorkflowDocumentStore, base: string): string {
	if (!documentStore.getNodeByName(base)) return base;
	let suffix = 1;
	while (documentStore.getNodeByName(`${base}${suffix}`)) suffix++;
	return `${base}${suffix}`;
}

function nodeNameFor(parameters: Record<string, string>): string {
	return `Click ${parameters.targetName || parameters.targetRole || 'element'}`.slice(0, 60);
}

/**
 * Adds Browser click nodes before a node, in the given order. The main connections that went
 * into the node now go into the first new node, and the last new node connects to the node.
 * The node and the nodes after it move right to make space. One undo step reverts it all.
 */
export function insertBrowserStepsBefore(
	documentStore: WorkflowDocumentStore,
	nodeName: string,
	steps: Array<Record<string, string>>,
): void {
	const target = documentStore.getNodeByName(nodeName);
	if (!target || steps.length === 0) return;

	const historyStore = useHistoryStore();
	const nodeType = useNodeTypesStore().getNodeType(target.type, target.typeVersion);
	const now = Date.now();
	const [x, y] = target.position;
	const shift = PUSH_NODES_OFFSET * steps.length;

	historyStore.startRecordingUndo();

	// Move the node, the nodes after it and their sub-nodes. Nodes to the left stay, so a loop
	// back to an earlier step does not move the start of the chain.
	const followers = documentStore.getChildNodes(nodeName, main);
	const toMove = new Set([nodeName, ...followers]);
	for (const name of [...toMove]) {
		for (const subNode of documentStore.getParentNodes(name, 'ALL_NON_MAIN')) toMove.add(subNode);
	}
	for (const name of toMove) {
		const node = documentStore.getNodeByName(name);
		if (!node || node.position[0] < x) continue;
		const oldPosition = node.position;
		const newPosition: [number, number] = [oldPosition[0] + shift, oldPosition[1]];
		documentStore.setNodePositionById(node.id, newPosition);
		historyStore.pushCommandToUndo(new MoveNodeCommand(name, oldPosition, newPosition, now));
	}

	const added: INodeUi[] = steps.map((parameters, index) => {
		const node: INodeUi = {
			id: '',
			name: uniqueName(documentStore, nodeNameFor(parameters)),
			type: target.type,
			typeVersion: target.typeVersion,
			position: [x + PUSH_NODES_OFFSET * index, y],
			parameters: { ...parameters },
		};
		assignNodeId(node);
		if (nodeType) {
			const withDefaults: INodeParameters | null = NodeHelpers.getNodeParameters(
				nodeType.properties,
				node.parameters,
				true,
				false,
				node,
				nodeType,
			);
			node.parameters = withDefaults ?? node.parameters;
		}
		documentStore.addNode(node);
		historyStore.pushCommandToUndo(new AddNodeCommand(node, now));
		return node;
	});

	const incoming = documentStore.incomingConnectionsByNodeName(nodeName)[main] ?? [];
	const sources = (incoming[0] ?? []).map((connection) => ({ ...connection }));
	const first = added[0].name;
	for (const source of sources) {
		const removed: [IConnection, IConnection] = [source, { node: nodeName, type: main, index: 0 }];
		documentStore.removeConnection({ connection: removed });
		historyStore.pushCommandToUndo(new RemoveConnectionCommand(removed, now));
		connect(documentStore, historyStore, [source, { node: first, type: main, index: 0 }], now);
	}

	const chain = [...added.map((node) => node.name), nodeName];
	for (let index = 0; index < chain.length - 1; index++) {
		connect(
			documentStore,
			historyStore,
			[
				{ node: chain[index], type: main, index: 0 },
				{ node: chain[index + 1], type: main, index: 0 },
			],
			now,
		);
	}

	historyStore.stopRecordingUndo();
}

function connect(
	documentStore: WorkflowDocumentStore,
	historyStore: ReturnType<typeof useHistoryStore>,
	connection: [IConnection, IConnection],
	timestamp: number,
) {
	documentStore.addConnection({ connection });
	historyStore.pushCommandToUndo(new AddConnectionCommand(connection, timestamp));
}
