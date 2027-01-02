import type { Component } from 'vue';

import { BRAND_ICON_FILLED_SUFFIX, BRAND_ICON_PREFIX } from './brandIcons';

/**
 * The 16px n8n brand icons, for the icon picker. Each one has a filled name; an icon without
 * a solid version draws its outline for that name too. `loadBrandIcons` loads this module once, on the
 * first `brand:` icon. See `brandIcons.ts` for the names.
 *
 * The outline SVGs are in the main bundle already, because `icons.ts` draws many Lucide names
 * with them (see `brand-icons.ts`). The lazy chunk adds only the solid SVGs and this name map.
 */

const outlineIcons = import.meta.glob<Component>('./custom/brand/*--outline-16.svg', {
	eager: true,
	import: 'default',
});
const solidIcons = import.meta.glob<Component>('./custom/brand/*--solid-16.svg', {
	eager: true,
	import: 'default',
});

const baseName = (path: string, suffix: string) =>
	path.slice(path.lastIndexOf('/') + 1, -suffix.length);

const solidByName = new Map(
	Object.entries(solidIcons).map(([path, icon]) => [baseName(path, '--solid-16.svg'), icon]),
);

/** The picker's icon names, in their outline form, sorted by name */
export const brandIconNames: string[] = [];

export const brandIconSet: Record<string, Component> = {};

for (const [path, outline] of Object.entries(outlineIcons)) {
	const name = baseName(path, '--outline-16.svg');
	brandIconSet[`${BRAND_ICON_PREFIX}${name}`] = outline;
	brandIconSet[`${BRAND_ICON_PREFIX}${name}${BRAND_ICON_FILLED_SUFFIX}`] =
		solidByName.get(name) ?? outline;
	brandIconNames.push(`${BRAND_ICON_PREFIX}${name}`);
}

brandIconNames.sort();
