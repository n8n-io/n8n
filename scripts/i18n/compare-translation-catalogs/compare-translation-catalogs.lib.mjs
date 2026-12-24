export const CATALOG_PATH = 'packages/frontend/@n8n/i18n/src/locales/en.json';

// 3.7.0 or n8n@3.7.0. Group 1 is the version without the prefix.
const VERSION = /^(?:n8n@)?(\d+\.\d+\.\d+)$/;

/** Returns the version that the argument names, or `null` when the argument is a file path. */
export function parseVersion(argument) {
	return VERSION.exec(argument)?.[1] ?? null;
}

export function catalogUrl(version) {
	return `https://raw.githubusercontent.com/n8n-io/n8n/n8n%40${version}/${CATALOG_PATH}`;
}

/**
 * Compares two flat catalogs. See `flattenCatalog` in `../shared/flatten-catalog.mjs`.
 * `added` and `changed` follow the order of the new catalog. `removed` follows the order of the old
 * catalog. A text is changed when it is not exactly equal, so a change in whitespace counts.
 */
export function compareCatalogs(oldCatalog, newCatalog) {
	const added = [];
	const changed = [];
	for (const [key, text] of Object.entries(newCatalog)) {
		if (!Object.hasOwn(oldCatalog, key)) {
			added.push([key, text]);
		} else if (oldCatalog[key] !== text) {
			changed.push([key, { old: oldCatalog[key], new: text }]);
		}
	}
	const removed = Object.entries(oldCatalog).filter(([key]) => !Object.hasOwn(newCatalog, key));

	return {
		added: Object.fromEntries(added),
		changed: Object.fromEntries(changed),
		removed: Object.fromEntries(removed),
	};
}
