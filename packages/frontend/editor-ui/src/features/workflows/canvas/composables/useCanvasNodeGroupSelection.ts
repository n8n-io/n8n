import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { storeToRefs, useVueFlow, useVueFlowStore } from '@xyflow/vue';
import type { IWorkflowGroup } from 'n8n-workflow';
import { isPresent } from '@/app/utils/typesUtils';
import {
	createCanvasGroupNodeId,
	isCanvasGroupNode,
	parseCanvasGroupNodeId,
	type BoundingBox,
	type CanvasConnection,
	type CanvasNodeOrGroup,
} from '../canvas.types';
import { computeGroupFrameRects } from './useCanvasMapping.groups';

export interface UseCanvasNodeGroupSelectionDeps {
	isEnabled: MaybeRefOrGetter<boolean>;
	getGroupById: (groupId: string) => IWorkflowGroup | undefined;
	getGroupForNode: (nodeId: string) => IWorkflowGroup | undefined;
	isEmptyGroup: (groupId: string) => boolean;
	isGroupCollapsed: (groupId: string) => boolean;
}

/**
 * Keeps the VueFlow selection consistent for expanded node groups, so a group
 * and its member nodes select as one unit:
 * - selecting the title bar selects every member node;
 * - deselecting the title bar of a fully selected group deselects the members;
 * - selecting every member selects the title bar;
 * - breaking a full selection (deselecting a member) deselects the title bar;
 * - a title bar mounting around a fully selected member set selects itself
 *   (grouping the current selection via toolbar/shortcut/context menu).
 *
 * On collapse, drop the newly hidden members. Later selections of collapsed
 * groups are left alone. Bulk operations expand membership at operation time
 * (see `selectedNodeIdsWithGroupMembers` in Canvas.vue).
 */
export function useCanvasNodeGroupSelection(deps: UseCanvasNodeGroupSelectionDeps) {
	const { getSelectedNodes, addSelectedNodes, removeSelectedNodes, getNode, getInternalNode } =
		useVueFlow<CanvasNodeOrGroup, CanvasConnection>();
	const { userSelectionActive, nodesSelectionActive, nodes } = storeToRefs(
		useVueFlowStore<CanvasNodeOrGroup, CanvasConnection>(),
	);

	// Selection snapshot from the last reconciliation — diffing against it
	// tells user-driven changes apart from our own.
	let lastSelectedIds = new Set<string>();
	const explicitlySelectedGroupIds = ref<Set<string>>(new Set());

	const selectedIds = computed(() => new Set(getSelectedNodes.value.map((node) => node.id)));
	// Vue Flow 2 builds the selected nodes again for each node change, also when the selection
	// stays the same. Reconcile only when the selected ids change.
	const selectedIdsKey = computed(() => [...selectedIds.value].sort().join('|'));

	// Track mounted groups and their collapse state, not changes to their layout.
	const groupCollapseState = computed<Map<string, boolean>>((previous) => {
		const state = new Map<string, boolean>();
		for (const node of nodes.value) {
			if (!isCanvasGroupNode(node)) continue;
			const id = parseCanvasGroupNodeId(node.id);
			if (id !== undefined) state.set(id, deps.isGroupCollapsed(id));
		}
		if (
			previous?.size === state.size &&
			[...state].every(([id, collapsed]) => previous.get(id) === collapsed)
		) {
			return previous;
		}
		return state;
	});
	let lastGroupCollapseState = groupCollapseState.value;

	// Mounted group title bars with their members, so that a change of members reconciles too
	const mountedGroupNodeIdsKey = computed(() =>
		nodes.value
			.filter(isCanvasGroupNode)
			.map((node) => {
				const groupId = parseCanvasGroupNodeId(node.id);
				const memberIds = groupId === undefined ? [] : (deps.getGroupById(groupId)?.nodeIds ?? []);
				return `${node.id}:${memberIds.join(',')}`;
			})
			.sort()
			.join('|'),
	);

	function expandedGroupOfGroupNode(id: string): IWorkflowGroup | undefined {
		const groupId = parseCanvasGroupNodeId(id);
		if (groupId === undefined || deps.isGroupCollapsed(groupId)) return undefined;
		const group = deps.getGroupById(groupId);
		return group && group.nodeIds.length > 0 ? group : undefined;
	}

	function expandedGroupOfMember(nodeId: string): IWorkflowGroup | undefined {
		if (parseCanvasGroupNodeId(nodeId) !== undefined) return undefined;
		const group = deps.getGroupForNode(nodeId);
		return group && !deps.isGroupCollapsed(group.id) ? group : undefined;
	}

	/** The selection the current one should become to satisfy the invariant. */
	function reconcile(currentIds: Set<string>): Set<string> {
		const added = [...currentIds].filter((id) => !lastSelectedIds.has(id));
		const removed = [...lastSelectedIds].filter((id) => !currentIds.has(id));
		const target = new Set(currentIds);

		// A change to the expansion default bypasses the title bar click handler.
		if (groupCollapseState.value !== lastGroupCollapseState) {
			for (const [id, collapsed] of groupCollapseState.value) {
				const wasCollapsed = lastGroupCollapseState.get(id);
				if (wasCollapsed === undefined || wasCollapsed === collapsed) continue;
				if (!collapsed && !target.has(createCanvasGroupNodeId(id))) continue;
				for (const memberId of deps.getGroupById(id)?.nodeIds ?? []) {
					if (collapsed) target.delete(memberId);
					else target.add(memberId);
				}
			}
		}

		// Selecting a title bar selects the group's members.
		for (const id of added) {
			const group = expandedGroupOfGroupNode(id);
			for (const memberId of group?.nodeIds ?? []) target.add(memberId);
		}

		// Deselecting a title bar while the members remained selected is a
		// group-level deselect — drop the members too. If members left the
		// selection alongside it, the selection was replaced; leave it as-is.
		for (const id of removed) {
			const group = expandedGroupOfGroupNode(id);
			if (!group?.nodeIds.every((memberId) => currentIds.has(memberId))) continue;
			for (const memberId of group.nodeIds) target.delete(memberId);
		}

		// Title bars sync to "all members selected". Checked for every group
		// the target selection touches — not just changed ids — so the
		// invariant also holds when a title bar mounts around an
		// already-selected member set (grouping the current selection).
		const groupsToCheck = new Map<string, IWorkflowGroup>();
		for (const id of target) {
			const group = expandedGroupOfMember(id) ?? expandedGroupOfGroupNode(id);
			if (group) groupsToCheck.set(group.id, group);
		}
		for (const group of groupsToCheck.values()) {
			const groupNodeId = createCanvasGroupNodeId(group.id);
			// A one-member expanded group must not swallow a direct click on its
			// only member. The title bar still selects the group explicitly (the
			// first reconciliation pass adds the member), but selecting the member
			// alone should leave the member as the selection target. A group that
			// mounts around an already-selected member is a grouping operation, so
			// it must still fold the selection into the new group.
			const isDirectMemberSelection =
				group.nodeIds.length === 1 &&
				!deps.isEmptyGroup(group.id) &&
				!target.has(groupNodeId) &&
				(lastGroupCollapseState.has(group.id) || added.includes(group.nodeIds[0]));
			if (isDirectMemberSelection) continue;
			if (group.nodeIds.every((memberId) => target.has(memberId))) {
				target.add(groupNodeId);
			} else {
				target.delete(groupNodeId);
			}
		}

		return target;
	}

	function applySelection(target: Set<string>, currentIds: Set<string>) {
		const targetNodes = [...target].map((id) => getNode(id)).filter(isPresent);
		if (targetNodes.length === 0) {
			removeSelectedNodes([...getSelectedNodes.value]);
			return;
		}
		// addSelectedNodes replaces the selection outside multi-selection mode
		// but only appends within it — the explicit remove covers the latter.
		addSelectedNodes(targetNodes);
		const nodesToRemove = [...currentIds]
			.filter((id) => !target.has(id))
			.map((id) => getNode(id))
			.filter(isPresent)
			.filter((node) => node.selected);
		if (nodesToRemove.length > 0) removeSelectedNodes(nodesToRemove);
	}

	/**
	 * Members of fully selected expanded groups. The group surfaces the
	 * selection as a whole, so these skip their individual selection ring.
	 */
	const fullySelectedGroupMemberIds = computed<Set<string>>(() => {
		const result = new Set<string>();
		if (!toValue(deps.isEnabled)) return result;
		const ids = selectedIds.value;
		for (const id of ids) {
			const group = expandedGroupOfGroupNode(id);
			if (!group?.nodeIds.every((memberId) => ids.has(memberId))) continue;
			for (const memberId of group.nodeIds) result.add(memberId);
		}
		return result;
	});

	/**
	 * Number of distinct elements in the selection, where a fully selected
	 * group counts as one element in place of its members. Drives whether the
	 * selection box is worth showing (a single element surfaces itself).
	 */
	const selectedElementCount = computed(() => {
		const memberIdsFoldedIntoGroups = fullySelectedGroupMemberIds.value;
		let count = 0;
		for (const node of getSelectedNodes.value) {
			if (!memberIdsFoldedIntoGroups.has(node.id)) count++;
		}
		return count;
	});

	watch([selectedIdsKey, userSelectionActive, mountedGroupNodeIdsKey, groupCollapseState], () => {
		if (!toValue(deps.isEnabled)) {
			explicitlySelectedGroupIds.value = new Set();
			lastSelectedIds = selectedIds.value;
			lastGroupCollapseState = groupCollapseState.value;
			return;
		}
		// Rubber-band selection updates continuously while the box is drawn;
		// reconcile once it settles so additions don't fight the box contents.
		if (userSelectionActive.value) {
			// Vue Flow 2 clears the selection in the same step as it starts the box, so this watcher
			// does not see the empty selection. Start from it, as with Vue Flow 1.
			lastSelectedIds = new Set();
			if (explicitlySelectedGroupIds.value.size > 0) explicitlySelectedGroupIds.value = new Set();
			return;
		}

		const currentIds = selectedIds.value;
		const added = [...currentIds].filter((id) => !lastSelectedIds.has(id));
		const removed = [...lastSelectedIds].filter((id) => !currentIds.has(id));
		const nextExplicitlySelectedGroupIds = new Set(explicitlySelectedGroupIds.value);
		for (const id of added) {
			const groupId = parseCanvasGroupNodeId(id);
			if (groupId) nextExplicitlySelectedGroupIds.add(groupId);
		}
		for (const id of removed) {
			const groupId = parseCanvasGroupNodeId(id);
			if (groupId) nextExplicitlySelectedGroupIds.delete(groupId);
		}
		explicitlySelectedGroupIds.value = nextExplicitlySelectedGroupIds;
		const target = reconcile(currentIds);
		const isInSync =
			target.size === currentIds.size && [...target].every((id) => currentIds.has(id));
		if (!isInSync) applySelection(target, currentIds);

		// Snapshot the applied state (not the computed target) so ids that
		// resolved to no node don't get re-processed as removals.
		lastSelectedIds = new Set(getSelectedNodes.value.map((node) => node.id));
		lastGroupCollapseState = groupCollapseState.value;

		// A selection that folds into a single element (one node, or one whole
		// group) surfaces itself — drop VueFlow's selection box.
		if (nodesSelectionActive.value && selectedElementCount.value <= 1) {
			nodesSelectionActive.value = false;
		}
	});

	/**
	 * Bounding box of the selection in flow coordinates, sized to full visual
	 * footprints: expanded groups contribute their whole frame, not just the
	 * VueFlow node (the title bar). For group-less selections this equals the
	 * native VueFlow selection box. Undefined when nothing is selected.
	 */
	const selectionBoxBounds = computed<BoundingBox | undefined>(() => {
		const selectedNodes = getSelectedNodes.value;
		if (selectedNodes.length === 0) return undefined;

		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;

		for (const node of selectedNodes) {
			const internalNode = getInternalNode(node.id);
			if (!internalNode) continue;
			const { x, y } = internalNode.internals.positionAbsolute;
			let width = internalNode.measured.width ?? 0;
			let height = internalNode.measured.height ?? 0;
			if (isCanvasGroupNode(node)) {
				const data = node.data;
				if (!data.isCollapsed) {
					const { expanded } = computeGroupFrameRects(data.nodesRect);
					width = Math.max(width, expanded.width);
					height = Math.max(height, expanded.height);
				}
			}
			if (x < minX) minX = x;
			if (y < minY) minY = y;
			if (x + width > maxX) maxX = x + width;
			if (y + height > maxY) maxY = y + height;
		}

		return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
	});

	return {
		fullySelectedGroupMemberIds,
		selectedElementCount,
		selectionBoxBounds,
		explicitlySelectedGroupIds: computed(() => explicitlySelectedGroupIds.value),
	};
}
