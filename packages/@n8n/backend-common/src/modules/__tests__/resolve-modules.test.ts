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
	const none = { missing: [], kept: [], ignored: [] };

	describe('a requirement', () => {
		const specs = manifest({
			base: { default: true },
			extra: {},
			top: { default: true, requires: ['base'] },
			opt: { requires: ['extra'] },
		});

		it('should be met when both modules are on', () => {
			expect(resolveModules(specs, { enabled: ['opt', 'extra'], disabled: [] })).toEqual({
				modules: ['base', 'extra', 'top', 'opt'],
				...none,
			});
		});

		it('should be missing when the environment disables the required module', () => {
			expect(resolveModules(specs, { enabled: [], disabled: ['base'] }).missing).toEqual([
				{ module: 'base', requiredBy: 'top' },
			]);
		});

		it('should be missing when the required module is off by default', () => {
			expect(resolveModules(specs, { enabled: ['opt'], disabled: [] }).missing).toEqual([
				{ module: 'extra', requiredBy: 'opt' },
			]);
		});

		it('should not matter when the dependent module is off', () => {
			expect(resolveModules(specs, { enabled: [], disabled: ['base', 'top'] })).toEqual({
				modules: [],
				...none,
			});
		});
	});

	describe('a legacy requirement', () => {
		const specs = manifest({
			base: { default: true },
			extra: {},
			kept: { default: true, requires: ['base'] },
			top: {
				default: true,
				requires: [
					{ module: 'kept', legacy: 'keep' },
					{ module: 'base', legacy: 'warn' },
					{ module: 'extra', legacy: 'warn' },
				],
			},
		});

		it('should keep the required module on with "keep"', () => {
			expect(resolveModules(specs, { enabled: [], disabled: ['kept'] })).toEqual({
				modules: ['base', 'kept', 'top'],
				...none,
				kept: [{ module: 'kept', requiredBy: 'top' }],
			});
		});

		it('should leave the required module off with "warn"', () => {
			const legacyOnly = manifest({
				base: { default: true },
				top: { default: true, requires: [{ module: 'base', legacy: 'warn' }] },
			});

			expect(resolveModules(legacyOnly, { enabled: [], disabled: ['base'] })).toEqual({
				modules: ['top'],
				...none,
				ignored: [{ module: 'base', requiredBy: 'top' }],
			});
		});

		it('should not report a required module that is off by default', () => {
			expect(resolveModules(specs, { enabled: [], disabled: [] })).toEqual({
				modules: ['base', 'kept', 'top'],
				...none,
			});
		});

		it('should check the requirements of a module that it keeps on', () => {
			expect(resolveModules(specs, { enabled: [], disabled: ['kept', 'base'] }).missing).toEqual([
				{ module: 'base', requiredBy: 'kept' },
			]);
		});
	});
});

describe('MODULE_MANIFEST', () => {
	it('should list each dependency before its dependents, so that the list shows the start order', () => {
		expect(sortModules(MODULE_MANIFEST, new Set(MODULE_NAMES))).toEqual(MODULE_NAMES);
	});

	it('should start with the default modules, without a warning', () => {
		const { missing, kept, ignored } = resolveModules(MODULE_MANIFEST, {
			enabled: [],
			disabled: [],
		});

		expect({ missing, kept, ignored }).toEqual({ missing: [], kept: [], ignored: [] });
	});

	it.each(MODULE_NAMES)('should start when the environment disables only %s', (name) => {
		const { missing } = resolveModules(MODULE_MANIFEST, { enabled: [], disabled: [name] });

		expect(missing).toEqual([]);
	});
});
