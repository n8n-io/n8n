import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import type { IDataObject } from 'n8n-workflow';

describe('Test Rename Keys Node', () => {
	const testHarness = new NodeTestHarness();
	testHarness.setupTests();

	describe('renames scoped to item data', () => {
		const marker = 'n8nRenameKeysMarker';
		const added = 'n8nRenameKeysAdded';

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
