import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import type { IDataObject } from 'n8n-workflow';

describe('Test Rename Keys Node', () => {
	const testHarness = new NodeTestHarness();
	testHarness.setupTests();

	const workflow = (keys: Array<{ currentKey: string; newKey: string }>) => ({
		nodes: [
			{
				id: 'rename',
				name: 'Rename Keys',
				type: 'n8n-nodes-base.renameKeys',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: { keys: { key: keys }, additionalOptions: {} },
			},
		],
		connections: {},
	});

	const trigger = (json: IDataObject) => ({ mode: 'manual' as const, input: { json } });

	describe('renames that share keys', () => {
		testHarness.setupTest({
			description: 'should swap two keys',
			input: {
				workflowData: workflow([
					{ currentKey: 'a', newKey: 'b' },
					{ currentKey: 'b', newKey: 'a' },
				]),
			},
			trigger: trigger({ a: 1, b: 2 }),
			output: { nodeData: { 'Rename Keys': [[{ json: { a: 2, b: 1 } }]] } },
		});

		testHarness.setupTest({
			description: 'should keep a value moved to a key that a later rename moves away',
			input: {
				workflowData: workflow([
					{ currentKey: 'a', newKey: 'b' },
					{ currentKey: 'b', newKey: 'c' },
				]),
			},
			trigger: trigger({ a: 1, b: 2 }),
			output: { nodeData: { 'Rename Keys': [[{ json: { b: 1, c: 2 } }]] } },
		});

		testHarness.setupTest({
			description: 'should keep a value moved under a key that a later rename moves away',
			input: {
				workflowData: workflow([
					{ currentKey: 'a', newKey: 'b.c' },
					{ currentKey: 'b', newKey: 'd' },
				]),
			},
			trigger: trigger({ a: 1, b: { x: 2 } }),
			output: { nodeData: { 'Rename Keys': [[{ json: { b: { c: 1 }, d: { x: 2 } } }]] } },
		});

		testHarness.setupTest({
			description:
				'should keep the value of the last rename when two renames have the same new key',
			input: {
				workflowData: workflow([
					{ currentKey: 'a', newKey: 'x' },
					{ currentKey: 'b', newKey: 'x' },
				]),
			},
			trigger: trigger({ a: 1, b: 2 }),
			output: { nodeData: { 'Rename Keys': [[{ json: { x: 2 } }]] } },
		});

		testHarness.setupTest({
			description: 'should copy a value when two renames have the same current key',
			input: {
				workflowData: workflow([
					{ currentKey: 'a', newKey: 'b' },
					{ currentKey: 'a', newKey: 'c' },
				]),
			},
			trigger: trigger({ a: 1 }),
			output: { nodeData: { 'Rename Keys': [[{ json: { b: 1, c: 1 } }]] } },
		});
	});

	describe('renames of keys with a dot in the name', () => {
		testHarness.setupTest({
			description: 'should swap a key with a dot in its name without changing a similar key',
			input: {
				workflowData: workflow([
					{ currentKey: 'qty', newKey: 'price.usd' },
					{ currentKey: 'price.usd', newKey: 'qty' },
				]),
			},
			trigger: trigger({ price: 10, 'price.usd': 20, qty: 30 }),
			output: {
				nodeData: { 'Rename Keys': [[{ json: { price: 10, 'price.usd': 30, qty: 20 } }]] },
			},
		});

		testHarness.setupTest({
			description: 'should keep a nested value when a key with the same path is copied twice',
			input: {
				workflowData: workflow([
					{ currentKey: 'a.b', newKey: 'x' },
					{ currentKey: 'a.b', newKey: 'y' },
				]),
			},
			trigger: trigger({ a: { b: 1 }, 'a.b': 2 }),
			output: { nodeData: { 'Rename Keys': [[{ json: { a: { b: 1 }, x: 2, y: 2 } }]] } },
		});
	});

	describe('renames that copy an object', () => {
		// An object shared between the input and the output would let the nested
		// rename write into the input and make the result circular.
		const input = { a: { id: 1 }, b: { id: 2 } };

		testHarness.setupTest(
			{
				description: 'should swap two objects and nest a copy without changing the input',
				input: {
					workflowData: workflow([
						{ currentKey: 'a', newKey: 'b' },
						{ currentKey: 'b', newKey: 'a' },
						{ currentKey: 'a', newKey: 'b.copy' },
					]),
				},
				trigger: trigger(input),
				output: {
					nodeData: {
						'Rename Keys': [[{ json: { a: { id: 2 }, b: { id: 1, copy: { id: 1 } } } }]],
					},
				},
			},
			{
				customAssertions() {
					expect(input).toEqual({ a: { id: 1 }, b: { id: 2 } });
				},
			},
		);
	});

	describe('renames scoped to item data', () => {
		const marker = 'n8nRenameKeysMarker';
		const added = 'n8nRenameKeysAdded';

		beforeEach(() => {
			Object.defineProperty(Object, marker, { value: 1, configurable: true, writable: true });
		});

		afterEach(() => {
			Reflect.deleteProperty(Object, marker);
			Reflect.deleteProperty(Object, added);
		});

		testHarness.setupTest({
			description: 'should only rename own properties of the item',
			input: {
				workflowData: workflow([
					{ currentKey: 'constructor', newKey: 'f' },
					{ currentKey: '__proto__', newKey: 'g' },
				]),
			},
			output: { nodeData: { 'Rename Keys': [[{ json: {} }]] } },
		});

		for (const [action, newKey] of [
			['remove', 'g'],
			['write', `f.${added}`],
		]) {
			testHarness.setupTest(
				{
					description: `should not ${action} properties of non-data values in the item`,
					input: { workflowData: workflow([{ currentKey: `f.${marker}`, newKey }]) },
					trigger: trigger({ f: Object as unknown as IDataObject }),
					output: { nodeData: {} },
				},
				{
					customAssertions: () => {
						expect(Object.hasOwn(Object, marker)).toBe(true);
						expect(Object.hasOwn(Object, added)).toBe(false);
					},
				},
			);
		}
	});
});
