import { MODULE_MANIFEST, MODULE_NAMES, type ModuleSpec } from '../module-manifest';
import { resolveModules, sortModules } from '../resolve-modules';

const manifest = <Name extends string>(specs: Record<Name, ModuleSpec<NoInfer<Name>>>) => specs;

describe('sortModules', () => {
	it('should keep the order of the manifest when it satisfies the dependencies', () => {
		const specs = manifest({ a: {}, b: { optional: ['a'] }, c: {} });

		expect(sortModules(specs, new Set(['c', 'b', 'a'] as const))).toEqual(['a', 'b', 'c']);
	});

	it('should move a dependency before its dependents', () => {
		const specs = manifest({ a: { requires: ['c'] }, b: {}, c: { optional: ['d'] }, d: {} });

		expect(sortModules(specs, new Set(['a', 'b', 'c', 'd'] as const))).toEqual([
			'd',
			'c',
			'a',
			'b',
		]);
	});

	it('should ignore a dependency that is not selected', () => {
		const specs = manifest({ a: { optional: ['b'] }, b: {} });

		expect(sortModules(specs, new Set(['a'] as const))).toEqual(['a']);
	});

	it('should name the modules of a cycle', () => {
		const specs = manifest({
			a: { optional: ['b'] },
			b: { requires: ['c'] },
			c: { optional: ['b'] },
		});

		expect(() => sortModules(specs, new Set(['a', 'b', 'c'] as const))).toThrow('b -> c -> b');
	});
});

describe('resolveModules', () => {
	const specs = manifest({
		base: {},
		middle: { requires: ['base'] },
		top: { default: true, requires: ['middle'] },
		extra: { optional: ['top'] },
	});

	it('should add the requirements of requirements', () => {
		expect(resolveModules(specs, { enabled: [], disabled: [] })).toEqual({
			modules: ['base', 'middle', 'top'],
			keptByRequirement: [],
		});
	});

	it('should keep a disabled module that an enabled module requires', () => {
		expect(resolveModules(specs, { enabled: [], disabled: ['base'] })).toEqual({
			modules: ['base', 'middle', 'top'],
			keptByRequirement: [{ module: 'base', requiredBy: 'middle' }],
		});
	});

	it('should not load the requirements of a disabled module', () => {
		expect(resolveModules(specs, { enabled: ['extra'], disabled: ['top'] })).toEqual({
			modules: ['extra'],
			keptByRequirement: [],
		});
	});
});

describe('MODULE_MANIFEST', () => {
	it('should list each dependency before its dependents, so that the list shows the start order', () => {
		expect(sortModules(MODULE_MANIFEST, new Set(MODULE_NAMES))).toEqual(MODULE_NAMES);
	});
});
