/**
 * Turns nested objects into dotted keys, such as `_reusableBaseText.roles.admin`.
 * A translation file and an `@:key` link use the same dotted form.
 * Keeps the order of the catalog. A catalog that is already flat does not change.
 * Throws when a value is not a text or an object.
 */
export function flattenCatalog(catalog) {
	const entries = [];
	const addEntries = (object, prefix) => {
		for (const [key, value] of Object.entries(object)) {
			const fullKey = prefix + key;
			if (typeof value === 'string') {
				entries.push([fullKey, value]);
			} else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
				addEntries(value, `${fullKey}.`);
			} else {
				throw new Error(`the value of "${fullKey}" must be a text or an object`);
			}
		}
	};
	addEntries(catalog, '');
	return Object.fromEntries(entries);
}
