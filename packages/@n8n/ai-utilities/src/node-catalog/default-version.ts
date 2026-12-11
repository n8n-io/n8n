/** The version fields of a node type description. */
export interface VersionedNodeDescription {
	version: number | number[];
	defaultVersion?: number;
}

const versionsOf = (description: VersionedNodeDescription): number[] =>
	Array.isArray(description.version) ? description.version : [description.version];

/**
 * The version a new node of this description gets. This is `defaultVersion`
 * when the description serves it, otherwise the latest version. A node can
 * ship a newer version that is opt-in, so the latest is not always the default.
 */
export function getDefaultNodeVersion(description: VersionedNodeDescription): number {
	const { defaultVersion } = description;
	const versions = versionsOf(description);
	if (defaultVersion !== undefined && versions.includes(defaultVersion)) return defaultVersion;
	return Math.max(...versions);
}

const servesDefaultVersion = (description: VersionedNodeDescription): boolean =>
	getDefaultNodeVersion(description) === description.defaultVersion;

/**
 * Of all the descriptions of one node type, pick the one that serves the
 * default version. Falls back to the description with the latest version.
 */
export function selectDefaultNodeDescription<T extends VersionedNodeDescription>(
	descriptions: T[],
): T | undefined {
	const withDefault = descriptions.find(servesDefaultVersion);
	if (withDefault) return withDefault;
	return descriptions.reduce<T | undefined>(
		(latest, description) =>
			!latest || Math.max(...versionsOf(description)) > Math.max(...versionsOf(latest))
				? description
				: latest,
		undefined,
	);
}
