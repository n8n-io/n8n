import { isRecord } from '@n8n/utils/is-record';
import type { NodeJSON, NodePorts, WorkflowJSON } from '@n8n/workflow-sdk';
import {
	DEFAULT_NODE_SIZE,
	GRID_SIZE,
	GROUP_HEADER_HEIGHT,
	GROUP_HEADER_WIDTH_COLLAPSED,
	GROUP_PADDING_X,
	GROUP_PADDING_Y_TOP,
	NODE_X_SPACING,
	NODE_Y_SPACING,
	getWorkflowNodeDimensions,
	isStickyNoteType,
	resolveNodePorts,
} from '@n8n/workflow-sdk';

import type { InstanceAiContext } from '../../types';

type Position = [number, number];

interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

const [NODE_WIDTH, NODE_HEIGHT] = DEFAULT_NODE_SIZE;

/** Horizontal step between a node and the one wired after it. */
const NODE_STEP_X = NODE_WIDTH + NODE_X_SPACING;

/** Type of the node that stands for a group on the collapsed canvas. */
const CHIP_TYPE = 'n8n-internal.groupChip';

/** Bound on the de-overlap walk so a pathological graph can't spin. */
const MAX_SEPARATION_STEPS = 50;

function snapToGrid(value: number): number {
	return Math.round(value / GRID_SIZE) * GRID_SIZE;
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

const nameOf = (node: NodeJSON) => node.name ?? '';

/** Everything reachable from `start` through `next`, in visit order. */
function reach<T>(start: Iterable<T>, next: (item: T) => Iterable<T>): Set<T> {
	const seen = new Set(start);
	for (const item of seen) for (const other of next(item)) seen.add(other);
	return seen;
}

/** The top-left corner of the positions, where a group hangs its chip. */
function cornerOf(positions: Position[]): Position {
	return [Math.min(...positions.map(([x]) => x)), Math.min(...positions.map(([, y]) => y))];
}

/**
 * The chip a collapsed group draws, hung off its members' top-left corner like
 * the canvas does (computeGroupFrameRects). Saved positions describe the
 * collapsed view: when a group expands, the canvas pushes its neighbours away.
 */
function chipBox([x, y]: Position): Box {
	return {
		x: snapToGrid(x - GROUP_PADDING_X),
		y: snapToGrid(y - GROUP_PADDING_Y_TOP - GROUP_HEADER_HEIGHT),
		width: GROUP_HEADER_WIDTH_COLLAPSED,
		height: GROUP_HEADER_HEIGHT,
	};
}

interface Group {
	id: string;
	members: NodeJSON[];
}

/** The groups that have members, with the member nodes resolved from their ids. */
function groupsOf(json: WorkflowJSON): Group[] {
	const byId = new Map(
		(json.nodes ?? []).flatMap((node) => (node.id ? [[node.id, node] as const] : [])),
	);
	return (json.nodeGroups ?? [])
		.map(({ id, nodeIds }) => ({
			id,
			members: nodeIds.flatMap((nodeId) => byId.get(nodeId) ?? []),
		}))
		.filter(({ members }) => members.length > 0);
}

/** Overlap test with a one-grid-cell gutter, so nodes never end up flush. */
function intersects(a: Box, b: Box): boolean {
	return !(
		a.x + a.width + GRID_SIZE <= b.x ||
		b.x + b.width + GRID_SIZE <= a.x ||
		a.y + a.height + GRID_SIZE <= b.y ||
		b.y + b.height + GRID_SIZE <= a.y
	);
}

interface Links {
	parentsOf: (name: string) => string[];
	childrenOf: (name: string) => string[];
}

/** Connections by node name in both directions, for the connection types that `keep` accepts. */
function linksOf(json: WorkflowJSON, keep: (type: string) => boolean = () => true): Links {
	const parents = new Map<string, string[]>();
	const children = new Map<string, string[]>();
	const push = (map: Map<string, string[]>, key: string, value: string) => {
		const list = map.get(key);
		if (list) list.push(value);
		else map.set(key, [value]);
	};
	for (const [from, connectionsByType] of Object.entries(json.connections ?? {})) {
		if (!isRecord(connectionsByType)) continue;
		for (const [type, groups] of Object.entries(connectionsByType)) {
			if (!keep(type) || !Array.isArray(groups)) continue;
			for (const group of groups) {
				if (!Array.isArray(group)) continue;
				for (const connection of group) {
					if (isRecord(connection) && typeof connection.node === 'string') {
						push(children, from, connection.node);
						push(parents, connection.node, from);
					}
				}
			}
		}
	}
	return {
		parentsOf: (name) => parents.get(name) ?? [],
		childrenOf: (name) => children.get(name) ?? [],
	};
}

/**
 * The wires of one picture: the wires of the workflow between the nodes that `pick`
 * returns, with each end replaced by the picked node.
 */
function pictureWires(
	json: WorkflowJSON,
	pick: (name: string) => NodeJSON | undefined,
): WorkflowJSON['connections'] {
	const wires: WorkflowJSON['connections'] = {};
	for (const [from, byType] of Object.entries(json.connections ?? {})) {
		const source = pick(from);
		if (!source) continue;
		for (const [type, outputs] of Object.entries(byType ?? {})) {
			if (!Array.isArray(outputs)) continue;
			const kept = outputs.map((output) =>
				(Array.isArray(output) ? output : []).flatMap((wire) => {
					const target = typeof wire?.node === 'string' ? pick(wire.node) : undefined;
					return target && target !== source ? [{ ...wire, node: nameOf(target) }] : [];
				}),
			);
			((wires[nameOf(source)] ??= {})[type] ??= []).push(...kept);
		}
	}
	return wires;
}

interface Survivor {
	node: NodeJSON;
	saved: Position;
}

/** A node that the saved workflow also has. */
interface Match extends Survivor {
	/** Index of the saved group that held the node, -1 for a free node. */
	origin: number;
}

/** True when the build moved survivors, i.e. it laid the whole graph out again. */
function wasRelaidOut(survivors: Survivor[]): boolean {
	return survivors.some(
		({ node, saved }) => node.position[0] !== saved[0] || node.position[1] !== saved[1],
	);
}

/**
 * Shift existing nodes right to make room for a node inserted between them, as
 * the canvas does on insert. The room is the extra gap that the build's layout
 * gave the insert, compared to the saved gap. Upstream nodes stay in place.
 *
 * Mutates the survivors' saved positions. Returns the existing parent of each
 * added node that is wired after one, directly or through other added nodes.
 */
function makeRoomForInsertions(
	survivors: Survivor[],
	added: NodeJSON[],
	json: WorkflowJSON,
): Map<NodeJSON, Survivor> {
	// Without a re-layout, the build's gaps say nothing about the saved canvas.
	if (!wasRelaidOut(survivors)) return new Map();

	const main = linksOf(json, (type) => type === 'main');
	const ai = linksOf(json, (type) => type.startsWith('ai_'));
	const survivorByName = new Map(survivors.map((survivor) => [nameOf(survivor.node), survivor]));
	const addedByName = new Map(added.map((node) => [nameOf(node), node]));
	const parentOf = new Map<NodeJSON, Survivor>();

	for (const node of added) {
		const parent = survivors.find((survivor) =>
			main.childrenOf(nameOf(survivor.node)).includes(nameOf(node)),
		);
		if (!parent) continue;

		// The added nodes after the parent keep their place relative to it, with their
		// AI sub-nodes.
		const run = reach([nameOf(node)], (name) =>
			[...main.childrenOf(name), ...ai.parentsOf(name)].filter((other) => addedByName.has(other)),
		);
		for (const name of run) {
			const member = addedByName.get(name);
			if (member && !parentOf.has(member)) parentOf.set(member, parent);
		}

		// The first existing nodes after the insert, reached through added nodes only.
		const next = new Set(
			[...run]
				.flatMap((name) => main.childrenOf(name))
				.flatMap((child) => survivorByName.get(child) ?? []),
		);
		// Appended after the parent, not inserted.
		if (next.size === 0) continue;

		// The downstream flow moves as one, with its AI sub-nodes.
		const downstream = reach(
			[...next].map((survivor) => nameOf(survivor.node)),
			(name) => [...main.childrenOf(name), ...ai.parentsOf(name)],
		);
		// ponytail: a loop back to the parent keeps the canvas as is.
		if (downstream.has(nameOf(parent.node))) continue;

		const room = Math.max(
			0,
			...[...next].map(
				(survivor) =>
					survivor.node.position[0] -
					parent.node.position[0] -
					(survivor.saved[0] - parent.saved[0]),
			),
		);
		for (const survivor of survivors) {
			if (downstream.has(nameOf(survivor.node))) {
				survivor.saved = [survivor.saved[0] + room, survivor.saved[1]];
			}
		}
	}

	return parentOf;
}

/** The typical offset from the build's position of a survivor to its saved position. */
function medianOffset(survivors: Survivor[]): Position {
	return [
		median(survivors.map(({ node, saved }) => saved[0] - node.position[0])),
		median(survivors.map(({ node, saved }) => saved[1] - node.position[1])),
	];
}

/**
 * Offset that carries the build's layout frame onto the saved canvas.
 *
 * The build runs in a sandbox with no view of the saved workflow, so whatever
 * `toJSON({ tidyUp: true })` produced sits in the layout engine's own coordinate
 * space (origin near 0) rather than wherever the user's nodes actually live.
 * Added nodes keep their relative arrangement; only the frame moves.
 */
function resolveTranslation(
	survivors: Survivor[],
	added: NodeJSON[],
	json: WorkflowJSON,
): Position {
	// The build re-laid out the whole graph, so survivors give us the mapping directly.
	if (wasRelaidOut(survivors)) return medianOffset(survivors);

	// The build kept the survivors' positions, so the layout engine skipped them and
	// only the added nodes were placed — in a frame unrelated to the saved canvas.
	// Anchor on a wired neighbour that did survive.
	const savedByName = new Map(survivors.map(({ node, saved }) => [nameOf(node), saved]));
	const { parentsOf, childrenOf } = linksOf(json);

	for (const node of added) {
		if (!node.name) continue;

		for (const parent of parentsOf(node.name)) {
			const anchor = savedByName.get(parent);
			if (anchor) {
				return [anchor[0] + NODE_STEP_X - node.position[0], anchor[1] - node.position[1]];
			}
		}

		for (const child of childrenOf(node.name)) {
			const anchor = savedByName.get(child);
			if (anchor) {
				return [anchor[0] - NODE_STEP_X - node.position[0], anchor[1] - node.position[1]];
			}
		}
	}

	// Nothing wired to an existing node — park the added set below the saved graph.
	const savedMinX = Math.min(...survivors.map(({ saved }) => saved[0]));
	const savedMaxY = Math.max(...survivors.map(({ saved }) => saved[1]));
	const [addedMinX, addedMinY] = cornerOf(added.map((node) => node.position));

	return [savedMinX - addedMinX, savedMaxY + NODE_HEIGHT + NODE_Y_SPACING - addedMinY];
}

/**
 * Move a block down until its footprint is clear of `occupied`.
 * ponytail: a block that does not get clear keeps its starting position.
 */
function placeClear(block: NodeJSON[], footprint: () => Box[], occupied: Box[]): void {
	const origin = block.map((node) => node.position);
	for (let step = 0; step < MAX_SEPARATION_STEPS; step++) {
		let deltaY: number | undefined;
		for (const box of footprint()) {
			const other = occupied.find((candidate) => intersects(box, candidate));
			if (!other) continue;
			deltaY = other.y + other.height + NODE_Y_SPACING - box.y;
			break;
		}
		if (deltaY === undefined) return;
		for (const node of block) {
			node.position = [node.position[0], snapToGrid(node.position[1] + deltaY)];
		}
	}
	block.forEach((node, i) => (node.position = origin[i]));
}

/**
 * Move the placed nodes of one picture, and the chips that can move, clear of the
 * nodes and chips already there.
 * `frames` holds the placed nodes, each with the offset that carried it onto the
 * saved canvas. Nodes with the same frame kept the build's arrangement, so they
 * cannot overlap each other, unless a chip took some of them along. They move in
 * blocks (wired to each other, with one frame), so the layout engine's rows stay intact.
 * Sticky notes are ignored on both sides, because they sit behind nodes.
 */
function separateNewNodes(
	frames: ReadonlyMap<NodeJSON, string>,
	movableChips: NodeJSON[],
	json: WorkflowJSON,
	nodePorts: ReadonlyMap<string, NodePorts> | undefined,
): void {
	const nodes = json.nodes ?? [];
	const placedByName = new Map([...frames.keys()].map((node) => [nameOf(node), node]));
	const byName = new Map(nodes.map((node) => [nameOf(node), node]));
	const { parentsOf, childrenOf } = linksOf(json);
	const sizes = getWorkflowNodeDimensions(json, nodePorts);

	const boxesOf = (members: Iterable<NodeJSON>): Box[] =>
		[...members]
			.filter((node) => !isStickyNoteType(node.type))
			.map((node) => {
				if (node.type === CHIP_TYPE) return chipBox(node.position);
				const size = sizes.get(nameOf(node)) ?? { width: NODE_WIDTH, height: NODE_HEIGHT };
				return { x: node.position[0], y: node.position[1], ...size };
			});
	const neighboursOf = (node: NodeJSON) => [
		...parentsOf(nameOf(node)),
		...childrenOf(nameOf(node)),
	];
	// Placed nodes wired to the node.
	const wiredTo = (node: NodeJSON) =>
		neighboursOf(node).flatMap((name) => placedByName.get(name) ?? []);

	const settled = new Set(
		nodes.filter((node) => !frames.has(node) && !movableChips.includes(node)),
	);

	// A chip moves when its own box lands on something. It takes along the placed nodes
	// wired to it, directly or through other placed nodes. A placed node that is also
	// wired to another existing node stays with that node instead. The nodes taken along
	// are placed again below.
	const takenBy = new Map<NodeJSON, NodeJSON>();
	for (const chip of movableChips) {
		const anchoredElsewhere = (node: NodeJSON) =>
			neighboursOf(node).some((name) => {
				const other = byName.get(name);
				return other !== undefined && other !== chip && !frames.has(other);
			});
		const block = [
			...reach([chip], (node) => wiredTo(node).filter((other) => !anchoredElsewhere(other))),
		].filter((node) => !takenBy.has(node));
		block.forEach((node) => takenBy.set(node, chip));
		placeClear(block, () => boxesOf([chip]), boxesOf(settled));
		settled.add(chip);
	}

	for (const start of frames.keys()) {
		if (settled.has(start)) continue;
		const block = [
			...reach([start], (node) =>
				wiredTo(node).filter(
					(other) =>
						frames.get(other) === frames.get(node) && takenBy.get(other) === takenBy.get(node),
				),
			),
		];
		placeClear(block, () => boxesOf(block), boxesOf(settled));
		block.forEach((node) => settled.add(node));
	}
}

/**
 * Reconcile one picture with its saved state. Survivors return to their saved
 * positions. The other nodes keep the build's arrangement around them: next to the
 * existing node they are wired after, or translated into the saved canvas's frame.
 * Then they move clear of anything they land on, and so do the chips that can move.
 */
function reconcile(
	picture: WorkflowJSON,
	survivors: Survivor[],
	movableChips: NodeJSON[],
	nodePorts: ReadonlyMap<string, NodePorts> | undefined,
): void {
	const savedBefore = new Map(survivors.map(({ node, saved }) => [node, saved]));
	const placed = picture.nodes.filter((node) => !savedBefore.has(node));
	const parentOf = makeRoomForInsertions(survivors, placed, picture);
	// A chip that moved right to make room is no longer known to be clear.
	const shiftedChips = survivors.flatMap(({ node, saved }) =>
		node.type === CHIP_TYPE && saved[0] !== savedBefore.get(node)?.[0] ? [node] : [],
	);
	const movable = [...new Set([...movableChips, ...shiftedChips])];
	const translation: Position =
		placed.length > 0 ? resolveTranslation(survivors, placed, picture) : [0, 0];
	// Read every offset before a position changes.
	const offsets = placed.map((node) => {
		const parent = parentOf.get(node);
		return [node, parent ? medianOffset([parent]) : translation] as const;
	});

	const frames = new Map<NodeJSON, string>();
	for (const { node, saved } of survivors) node.position = saved;
	for (const [node, offset] of offsets) {
		node.position = [
			snapToGrid(node.position[0] + offset[0]),
			snapToGrid(node.position[1] + offset[1]),
		];
		frames.set(node, offset.join());
	}

	if (frames.size > 0 || movable.length > 0) {
		separateNewNodes(frames, movable, picture, nodePorts);
	}
}

interface GroupPlan {
	members: NodeJSON[];
	/** Stands for the group on the collapsed canvas. Its position is the members' corner. */
	chip: NodeJSON;
	/** Corner of the members before the chip is placed on the canvas. */
	corner: Position;
	/** Where the corner sits on the saved canvas, when the group has a place there. */
	anchor?: Position;
	/** True when the group moves if its chip lands on something. */
	movable: boolean;
	/** True when the existing members keep their saved arrangement. */
	keepsInside: boolean;
}

/**
 * For updates, restore the saved layout and fit the build's changes into it.
 *
 * The sandbox build has no view of the saved workflow, so `toJSON({ tidyUp: true })`
 * lays the whole graph out from scratch and every node lands wherever the layout
 * engine put it — scattering a canvas the user had arranged by hand. Reconciling by
 * id (name for nodes without one) keeps the user's layout authoritative, so a
 * renamed node keeps its place, mirroring ensureWebhookIds.
 *
 * The canvas is reconciled as two kinds of picture. The collapsed canvas shows the
 * free nodes and one chip for each group. The inside of each group hangs off its
 * chip. A saved position is only clear of the nodes in the same picture, because
 * the members of a collapsed group hide behind its chip.
 *
 * In each picture, existing nodes keep their place. Added nodes take the build's
 * arrangement next to the existing node they are wired after, and the existing
 * nodes after an insert move right to make room. Then added nodes move clear of
 * anything they land on.
 *
 * A group whose existing members all come from one saved group, or were all free
 * nodes, keeps their arrangement. When existing nodes from different places meet
 * in a group, the group takes the build's layout. A node that left a group was
 * hidden, so the build places it on the collapsed canvas.
 */
export async function preserveExistingNodePositions(
	json: WorkflowJSON,
	workflowId: string | undefined,
	ctx: InstanceAiContext,
): Promise<void> {
	if (!workflowId) return;

	let existing: WorkflowJSON;
	try {
		existing = await ctx.workflowService.getAsWorkflowJSON(workflowId);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(
			`Failed to load existing workflow ${workflowId} to preserve node positions: ${message}`,
			{ cause: error },
		);
	}

	// Saved positions are claimed by id first: preserveExistingNodeIds has just run,
	// so a surviving node carries its saved id even after a rename. Name is the
	// fallback for a node without one, and a position claimed by id is not handed
	// out again by name.
	type SavedNode = { position: Position; origin: number };
	const savedById = new Map<string, SavedNode>();
	const savedByName = new Map<string, SavedNode>();
	const savedGroups = groupsOf(existing);
	for (const node of existing.nodes ?? []) {
		if (!Array.isArray(node.position)) continue;
		const saved: SavedNode = {
			position: [node.position[0], node.position[1]],
			origin: savedGroups.findIndex(({ members }) => members.includes(node)),
		};
		if (node.id) savedById.set(node.id, saved);
		if (node.name) savedByName.set(node.name, saved);
	}
	if (savedById.size === 0 && savedByName.size === 0) return;

	const nodes = json.nodes ?? [];
	const matchOf = new Map<NodeJSON, Match>();
	const claimed = new Set<SavedNode>();
	const claim = (node: NodeJSON, saved: SavedNode | undefined) => {
		if (!saved || claimed.has(saved)) return;
		claimed.add(saved);
		matchOf.set(node, { node, saved: saved.position, origin: saved.origin });
	};
	for (const node of nodes) claim(node, node.id ? savedById.get(node.id) : undefined);
	for (const node of nodes) {
		if (!matchOf.has(node)) claim(node, node.name ? savedByName.get(node.name) : undefined);
	}

	// Every node is new (or replaced) — there is no prior layout left to honour.
	if (matchOf.size === 0) return;

	const nodeTypes = ctx.nodeTypesProvider;
	const nodePorts = nodeTypes && (await resolveNodePorts(json, nodeTypes));

	const groups = groupsOf(json);
	const groupOf = new Map<NodeJSON, number>();
	groups.forEach(({ members }, index) =>
		members.forEach((member) => {
			if (!groupOf.has(member)) groupOf.set(member, index);
		}),
	);
	// When a saved group splits, only one group inherits its chip: the group that kept
	// its id, or else the group with most of its members.
	const heirOf = savedGroups.map(({ id }, origin) => {
		const counts = new Map<number, number>();
		for (const match of matchOf.values()) {
			const index = groupOf.get(match.node);
			if (match.origin === origin && index !== undefined) {
				counts.set(index, (counts.get(index) ?? 0) + 1);
			}
		}
		const [largest] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
		return [...counts.keys()].find((index) => groups[index].id === id) ?? largest?.[0];
	});
	const savedCornerOf = (origin: number) =>
		cornerOf(savedGroups[origin].members.map((member) => member.position));

	const usedNames = new Set(nodes.map(nameOf));
	const plans: GroupPlan[] = [];
	for (const index of new Set(groupOf.values())) {
		const members = nodes.filter((node) => groupOf.get(node) === index);
		const held = members.flatMap((member) => matchOf.get(member) ?? []);
		const origins = [...new Set(held.map(({ origin }) => origin))];
		const [origin] = origins;
		const keepsInside = origins.length === 1;
		const buildCorner = cornerOf(members.map((member) => member.position));
		let corner = buildCorner;
		let anchor: Position | undefined;

		if (keepsInside) {
			// Only the added members are placed. The chip of a saved group stays where it
			// was, so the inside moves as one when an added member changes its corner.
			const inGroup = new Map(members.map((member) => [nameOf(member), member]));
			const inside = {
				...json,
				nodes: members,
				connections: pictureWires(json, (name) => inGroup.get(name)),
				nodeGroups: [],
			};
			reconcile(inside, held, [], nodePorts);
			corner = cornerOf(members.map((member) => member.position));
			// A part that split off a saved group has no place of its own on the canvas.
			if (origin === -1) anchor = cornerOf(held.map(({ saved }) => saved));
			else if (heirOf[origin] === index) anchor = savedCornerOf(origin);
		} else {
			// The inside takes the build's layout. The chip stays at the leftmost saved chip
			// that the group inherits. Without one, it hangs off the members that were free.
			const inherited = origins
				.filter((from) => from !== -1 && heirOf[from] === index)
				.map(savedCornerOf)
				.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
			const wereFree = held.filter((match) => match.origin === -1);
			anchor =
				inherited[0] ??
				(wereFree.length > 0 ? cornerOf(wereFree.map(({ saved }) => saved)) : undefined);
		}

		// A saved group with the same members is clear at its saved place. Any other chip
		// can land on something.
		const unchanged =
			keepsInside &&
			origin !== -1 &&
			held.length === members.length &&
			members.length === savedGroups[origin].members.length;
		let name = `group chip ${index}`;
		while (usedNames.has(name)) name += ' ';
		usedNames.add(name);
		plans.push({
			members,
			chip: { id: name, name, type: CHIP_TYPE, typeVersion: 1, position: buildCorner },
			corner,
			anchor,
			movable: anchor !== undefined && !unchanged,
			keepsInside,
		});
	}

	// The collapsed canvas as a workflow: free nodes, chips, and the wires between them.
	const planOf = new Map(plans.flatMap((plan) => plan.members.map((member) => [member, plan])));
	const byName = new Map(nodes.map((node) => [nameOf(node), node]));
	const freeNodes = nodes.filter((node) => !planOf.has(node));
	const canvas = {
		...json,
		nodes: [...freeNodes, ...plans.map((plan) => plan.chip)],
		connections: pictureWires(json, (name) => {
			const node = byName.get(name);
			return node && (planOf.get(node)?.chip ?? node);
		}),
		nodeGroups: [],
	};
	// A node that was hidden in a group has no saved position on the collapsed canvas.
	const survivors: Survivor[] = [
		...freeNodes.flatMap((node) => {
			const match = matchOf.get(node);
			return match && match.origin === -1 ? [match] : [];
		}),
		...plans.flatMap((plan) => (plan.anchor ? [{ node: plan.chip, saved: plan.anchor }] : [])),
	];
	if (survivors.length > 0) {
		reconcile(
			canvas,
			survivors,
			plans.filter((plan) => plan.movable).map((plan) => plan.chip),
			nodePorts,
		);
	}

	// The inside of each group moves with its chip.
	for (const { chip, corner, members, keepsInside } of plans) {
		const deltaX = chip.position[0] - corner[0];
		const deltaY = chip.position[1] - corner[1];
		if (deltaX === 0 && deltaY === 0) continue;
		// A saved arrangement can be off the grid. It moves as it is.
		const settle = keepsInside ? (value: number) => value : snapToGrid;
		for (const member of members) {
			member.position = [settle(member.position[0] + deltaX), settle(member.position[1] + deltaY)];
		}
	}
}
