import type { Edge, Node } from '@xyflow/vue';

import { reconcileEdges, reconcileNodes } from './canvasElements.reconcile';

function node(id: string, fields: Partial<Node> = {}): Node {
	return { id, position: { x: 0, y: 0 }, data: {}, ...fields };
}

function edge(id: string, fields: Partial<Edge> = {}): Edge {
	return { id, source: 'a', target: 'b', ...fields };
}

describe('reconcileNodes', () => {
	it('should keep the selection and the measured size of a node that stays', () => {
		const current = [node('a', { selected: true, measured: { width: 100, height: 80 } })];

		const [result] = reconcileNodes([node('a')], current);

		expect(result.selected).toBe(true);
		expect(result.measured).toEqual({ width: 100, height: 80 });
	});

	it('should take every other field from the new node', () => {
		const current = [
			node('a', { position: { x: 1, y: 1 }, data: { name: 'Old' }, draggable: true }),
		];
		const next = node('a', { position: { x: 5, y: 6 }, data: { name: 'New' }, draggable: false });

		const [result] = reconcileNodes([next], current);

		expect(result.position).toEqual({ x: 5, y: 6 });
		expect(result.data).toEqual({ name: 'New' });
		expect(result.draggable).toBe(false);
	});

	it('should take the selection from the current node, not from the new node', () => {
		const [result] = reconcileNodes(
			[node('a', { selected: true })],
			[node('a', { selected: false })],
		);

		expect(result.selected).toBe(false);
	});

	it('should use a new node as it is when its id is new', () => {
		const added = node('b', { selected: true });

		const result = reconcileNodes([added], [node('a', { selected: true })]);

		expect(result).toEqual([added]);
		expect(result[0]).toBe(added);
	});

	it('should remove nodes whose ids are not in the new nodes', () => {
		const result = reconcileNodes([node('b')], [node('a'), node('b')]);

		expect(result.map(({ id }) => id)).toEqual(['b']);
	});

	it('should keep the order of the new nodes', () => {
		const result = reconcileNodes(
			[node('c'), node('a'), node('b')],
			[node('a'), node('b'), node('c')],
		);

		expect(result.map(({ id }) => id)).toEqual(['c', 'a', 'b']);
	});

	it('should not change its arguments', () => {
		const current = [
			Object.freeze(
				node('a', { selected: true, measured: Object.freeze({ width: 1, height: 2 }) }),
			),
		];
		const next = [Object.freeze(node('a'))];

		const result = reconcileNodes(next, current);

		expect(result[0]).not.toBe(next[0]);
		expect(next[0].selected).toBeUndefined();
	});

	it('should return an empty array for no new nodes', () => {
		expect(reconcileNodes([], [node('a')])).toEqual([]);
	});
});

describe('reconcileEdges', () => {
	it('should keep the selection of an edge that stays', () => {
		const [result] = reconcileEdges([edge('e', { label: 'New' })], [edge('e', { selected: true })]);

		expect(result.selected).toBe(true);
		expect(result.label).toBe('New');
	});

	it('should remove edges whose ids are not in the new edges and keep the new order', () => {
		const result = reconcileEdges([edge('c'), edge('b')], [edge('a'), edge('b'), edge('c')]);

		expect(result.map(({ id }) => id)).toEqual(['c', 'b']);
	});

	it('should use a new edge as it is when its id is new', () => {
		const added = edge('n');

		expect(reconcileEdges([added], [])[0]).toBe(added);
	});

	it('should not change its arguments', () => {
		const next = [Object.freeze(edge('e'))];

		reconcileEdges(next, [Object.freeze(edge('e', { selected: true }))]);

		expect(next[0].selected).toBeUndefined();
	});
});
