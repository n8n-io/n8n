import { getN8nVersion } from '@n8n/backend-common';
import { gt, valid } from 'semver';
import type { ZodError } from 'zod';

/**
 * The sentence to add when a package file fails validation because a newer n8n exported it.
 * An older instance cannot read a file format that a newer one writes, so the user must update.
 * Returns an empty string when the source is not newer or its version is unknown.
 */
export function newerSourceVersionHint(
	sourceN8nVersion: string | undefined,
	instanceVersion: string = getN8nVersion(),
): string {
	// Compare full versions, so a release counts as newer than its own prerelease.
	if (sourceN8nVersion === undefined || !valid(sourceN8nVersion) || !valid(instanceVersion)) {
		return '';
	}
	if (!gt(sourceN8nVersion, instanceVersion)) return '';

	return ` The package comes from n8n ${sourceN8nVersion}, which is newer than this instance (${instanceVersion}). Update this instance to apply the package.`;
}

/**
 * The sentences to add when a package file fails validation because it has fields that this
 * version does not know. A newer n8n adds fields when the format grows, but a hand edit can add
 * one too, so the hint names the fields and both fixes. Needs no manifest, so a reader that works
 * from the entity files alone can use it.
 */
export function unknownFieldsHint(error: ZodError): string {
	const unknown = error.issues.flatMap((issue) =>
		issue.code === 'unrecognized_keys' ? issue.keys : [],
	);
	if (unknown.length === 0) return '';
	return ` This n8n version does not know the fields ${unknown.join(', ')}. If the package comes from a newer n8n version, update this instance. If someone edited the file, remove the fields.`;
}
