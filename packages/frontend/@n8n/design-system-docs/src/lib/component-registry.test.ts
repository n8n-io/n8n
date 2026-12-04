import { beforeAll, describe, expect, it } from 'vitest';
import { getComponentApi, getReferenceGroups } from './component-registry.ts';

const name = 'N8nButton';

/** The first read loads the design system program, which takes a few seconds. */
beforeAll(() => {
	getComponentApi(name);
}, 60_000);

describe('getComponentApi', () => {
	it('reads props, with defaults and descriptions, from the design system source', () => {
		const variant = getComponentApi(name).props.find((entry) => entry.name === 'variant');

		expect(variant).toMatchObject({ required: false, default: '"solid"' });
		expect(variant?.type).toContain('"solid"');
		expect(variant?.description).not.toBe('');
	});

	it('shows the authored type when the resolved type is too long', () => {
		expect(getComponentApi(name).props).toContainEqual(
			expect.objectContaining({ name: 'icon', type: 'IconName' }),
		);
	});

	it('reads emits and slots, and leaves out event handler props', () => {
		const dialog = getComponentApi('N8nDialog');

		expect(dialog.emits.map((entry) => entry.name)).toContain('update:open');
		expect(dialog.props.map((entry) => entry.name)).not.toContain('onUpdate:open');
		expect(getComponentApi(name).slots.map((entry) => entry.name)).toEqual(['default', 'icon']);
	});

	it('throws for an unknown component', () => {
		expect(() => getComponentApi('N8nDoesNotExist')).toThrow(
			'Unknown component in RefTable: N8nDoesNotExist',
		);
	});
});

describe('getReferenceGroups', () => {
	it('returns the groups in a fixed order', () => {
		expect(getReferenceGroups(name).map((group) => group.key)).toEqual([
			'props',
			'emits',
			'slots',
			'variables',
		]);
	});

	it('gives one row per prop, with the name, the required flag, and the default', () => {
		const rows = getReferenceGroups(name)[0]?.rows ?? [];
		const row = (prop: string) => rows.find((entry) => entry[0]?.value === prop);

		expect(row('variant')?.[0]).toEqual({ value: 'variant', code: true, required: false });
		expect(row('variant')?.[2]).toEqual({ value: '"solid"', code: true });
		expect(row('label')?.[2]).toEqual({ value: '—', code: false });
	});

	it('shows a dash for an empty default and description in emits and slots', () => {
		for (const group of getReferenceGroups(name).slice(1, 3)) {
			for (const row of group.rows) {
				expect(row[2]).toEqual({ value: '—', code: false });
				expect(row[3]?.value).not.toBe('');
			}
		}
	});

	it('formats CSS variables and uses an empty list by default', () => {
		expect(getReferenceGroups(name)[3]?.rows).toEqual([]);
		expect(
			getReferenceGroups(name, [
				{ name: '--button--color', description: 'Text colour' },
				{ name: '--button--gap', description: '' },
			])[3]?.rows,
		).toEqual([
			[
				{ value: '--button--color', code: true },
				{ value: 'Text colour', code: false },
			],
			[
				{ value: '--button--gap', code: true },
				{ value: '—', code: false },
			],
		]);
	});

	it('throws for an unknown component', () => {
		expect(() => getReferenceGroups('N8nDoesNotExist')).toThrow('Unknown component in RefTable');
	});
});
