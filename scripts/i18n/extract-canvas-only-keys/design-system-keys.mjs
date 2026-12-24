import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The English catalog of the design system, from the root of the repository. */
export const DESIGN_SYSTEM_CATALOG_PATH =
	'packages/frontend/@n8n/design-system/src/locale/lang/en.ts';

/** The prefix of the design-system keys in `ui.json`. */
export const DESIGN_SYSTEM_KEY_PREFIX = 'designSystem.';

/**
 * Reads the English catalog of the design system. Node.js removes the TypeScript types when it
 * imports the file.
 */
export async function loadDesignSystemCatalog(root) {
	const path = resolve(root, DESIGN_SYSTEM_CATALOG_PATH);
	if (!existsSync(path)) throw new Error(`The design-system catalog does not exist: ${path}`);

	const { default: catalog } = await import(pathToFileURL(path).href);
	if (catalog === null || typeof catalog !== 'object' || Array.isArray(catalog)) {
		throw new Error(`${path} must export an object.`);
	}
	for (const [key, value] of Object.entries(catalog)) {
		if (typeof value !== 'string') {
			throw new Error(`${path}: the value of "${key}" must be a text.`);
		}
	}
	return catalog;
}

/**
 * Gives each key of the design-system catalog the `designSystem.` prefix. The output has all the
 * keys, because the script does not find which design-system texts a user can see.
 */
export function prefixDesignSystemKeys(catalog) {
	return Object.fromEntries(
		Object.entries(catalog).map(([key, value]) => [`${DESIGN_SYSTEM_KEY_PREFIX}${key}`, value]),
	);
}
