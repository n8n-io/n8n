import type { IDataObject } from 'n8n-workflow';

import { selectMergeMethod as selectMergeMethodV2 } from '../v2/utils';
import { selectMergeMethod as selectMergeMethodV3 } from '../v3/helpers/utils';

describe.each([
	['v2', selectMergeMethodV2],
	['v3', selectMergeMethodV3],
])('selectMergeMethod %s with deep merge and minimized empty fields', (_, selectMergeMethod) => {
	const mergeIntoSingleObject = selectMergeMethod({
		resolveClash: 'preferInput1',
		mergeMode: 'deepMerge',
		overrideEmpty: true,
	});

	it('should keep target values where the source is empty', () => {
		const target = { a: 'x', b: { c: 1, d: 'y' }, list: [{ n: 1 }, { n: 2 }] };
		const source = { a: '', b: { c: null, e: 2 }, list: [{ m: 1 }] };

		expect(mergeIntoSingleObject(target, source)).toEqual({
			a: 'x',
			b: { c: 1, d: 'y', e: 2 },
			list: [{ n: 1, m: 1 }, { n: 2 }],
		});
	});

	it('should keep empty target fields named like built-in methods', () => {
		const target = { toString: '', valueOf: null, n: { hasOwnProperty: '' } };

		expect(mergeIntoSingleObject(target, {})).toEqual(target);
	});

	it('should not change the input objects', () => {
		const target = { b: { c: 1 }, list: [{ n: 1 }] };
		const source = { b: { d: 2 }, list: [{ m: 1 }] };

		mergeIntoSingleObject(target, source);

		expect(target).toEqual({ b: { c: 1 }, list: [{ n: 1 }] });
		expect(source).toEqual({ b: { d: 2 }, list: [{ m: 1 }] });
	});

	it('should not modify shared objects referenced by the target', () => {
		const key = 'n8nMergeMarker';
		const target = { list: [Object.prototype] } as unknown as IDataObject;

		try {
			mergeIntoSingleObject(target, { list: [{ [key]: 'x' }] });
			expect(Object.hasOwn(Object.prototype, key)).toBe(false);
		} finally {
			Reflect.deleteProperty(Object.prototype, key);
		}
	});
});
