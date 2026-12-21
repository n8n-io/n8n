import { describe, expect, it } from 'vitest';
import { getTokenSections } from './design-tokens.ts';

/**
 * These tests read the installed `@n8n/design-system` package.
 * They check the structure of the output, not exact values, so they pass after a design system update.
 */
const sections = getTokenSections();

/** Return the section that starts with the given heading. */
function section(heading: string): string {
	const match = sections.find((entry) => entry.startsWith(`${heading}\n`));

	if (!match) {
		throw new Error(`Missing section: ${heading}`);
	}

	return match;
}

describe('getTokenSections', () => {
	it('returns the sections in a fixed order', () => {
		expect(sections.map((entry) => entry.split('\n')[0])).toEqual([
			'## Colours',
			'## Type',
			'## Spacing',
			'## Height',
			'## Radius',
			'## Shadow',
			'## Motion',
			'## Icons',
		]);
	});

	it('lists semantic colours with light and dark values', () => {
		const colours = section('## Colours');

		for (const heading of [
			'### Brand',
			'### UI',
			'### Text',
			'### Icon',
			'### Status',
			'### Primitives',
		]) {
			expect(colours).toContain(heading);
		}

		expect(colours).toContain('| Token | Light | Dark |');
		expect(colours).toMatch(/\| `--background--brand` \| `[^`]+` \| `[^`]+` \|/);
	});

	it('groups colour primitives and leaves out deprecated ones', () => {
		const colours = section('## Colours');

		expect(colours).toMatch(/#### [A-Z]/);
		expect(colours).not.toContain('#### Deprecated');
		expect(colours).toMatch(/\| `--color--[\w-]+` \| `[^`]+` \|/);
	});

	it('lists type tokens by category', () => {
		const type = section('## Type');

		expect(type).toMatch(/\| `--font-family[\w-]*` \|/);
		expect(type).toMatch(/\| `--font-size--[\w-]+` \|/);
		expect(type).toMatch(/\| `--font-weight--[\w-]+` \|/);
		expect(type).toMatch(/\| `--line-height--[\w-]+` \|/);
		expect(type).toMatch(/\| `--letter-spacing--[\w-]+` \|/);
	});

	it('lists radius, shadow, and motion tokens', () => {
		expect(section('## Height')).toMatch(/\| `--height--[\w-]+` \|/);
		expect(section('## Radius')).toMatch(/\| `--radius[\w-]*` \|/);
		expect(section('## Shadow')).toContain('| Token | Light | Dark |');
		expect(section('## Motion')).toMatch(/\| `--duration--[\w-]+` \|/);
		expect(section('## Motion')).toMatch(/\| `--easing--[\w-]+` \|/);
	});

	it('escapes pipes in values so table cells stay intact', () => {
		for (const line of sections
			.join('\n')
			.split('\n')
			.filter((entry) => entry.startsWith('| `'))) {
			expect(line.replaceAll('\\|', '').match(/\|/g)?.length).toBeGreaterThanOrEqual(3);
		}
	});

	it('lists icon names sorted, as inline code', () => {
		const names = section('## Icons').split('\n\n')[2]?.split(', ') ?? [];

		expect(names.length).toBeGreaterThan(0);
		expect(names.every((name) => /^`[^`]+`$/.test(name))).toBe(true);
		const bare = names.map((name) => name.slice(1, -1));
		expect(bare).toEqual([...bare].sort());
	});
});
