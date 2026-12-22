import type { CredentialResolution, CredentialResolutionFailure } from './credential.types';
import type { CredentialMissingMode } from '../../n8n-packages.types';
import { getRequirementConsumerIds } from '../../spec/requirement-consumers';
import type {
	PackageCredentialRequirement,
	PackageRequirementConsumer,
} from '../../spec/requirements.schema';

/**
 * Whether the import can create the credential that a `not_found` failure names. A credential
 * that exists on the instance, and that the project cannot use, cannot be created again.
 */
export function canStubNotFoundFailure(failure: CredentialResolutionFailure): boolean {
	return (
		failure.kind === 'not_found' &&
		failure.targetId === undefined &&
		failure.type !== undefined &&
		(failure.reason === undefined || failure.reason === 'not-on-instance') &&
		failure.existsOnInstance !== true
	);
}

/**
 * Whether the request lets this reference stay unresolved: the matcher looked for the
 * credential that the package names, and found none that the project can use.
 */
export function canStayUnresolved(
	failure: CredentialResolutionFailure,
	allowedIds: ReadonlySet<string> | undefined,
): boolean {
	return (
		failure.kind === 'not_found' &&
		failure.targetId === undefined &&
		allowedIds?.has(failure.sourceId) === true
	);
}

/**
 * Classifies which unresolved credential references block the import, per missing-mode
 * policy. Read-only — never writes.
 */
const rescueStubbable = (resolution: CredentialResolution): CredentialResolutionFailure[] =>
	resolution.failures.filter((failure) => !canStubNotFoundFailure(failure));

/* eslint-disable @typescript-eslint/naming-convention -- API credential missing mode keys */
const BLOCKING_FAILURES: Record<
	CredentialMissingMode,
	(resolution: CredentialResolution) => CredentialResolutionFailure[]
> = {
	'must-preexist': (resolution) => resolution.failures,
	'create-stub': rescueStubbable,
	'create-with-values': rescueStubbable,
};
/* eslint-enable @typescript-eslint/naming-convention */

export function credentialBlockingFailures(
	mode: CredentialMissingMode,
	resolution: CredentialResolution,
): CredentialResolutionFailure[] {
	return BLOCKING_FAILURES[mode](resolution);
}

export function credentialsToStub(
	mode: CredentialMissingMode,
	resolution: CredentialResolution,
): CredentialResolutionFailure[] {
	if (!credentialMissingModeCreates(mode)) return [];

	return [
		...new Map(
			resolution.failures
				.filter((failure) => canStubNotFoundFailure(failure))
				.map((failure) => [failure.sourceId, failure] as const),
		).values(),
	];
}

/** Whether the mode fills an unresolved reference by creating the credential. */
export function credentialMissingModeCreates(mode: CredentialMissingMode): boolean {
	return mode === 'create-stub' || mode === 'create-with-values';
}

/** Whether the mode seeds created credentials from the package's bundled expression data. */
export function credentialMissingModeUsesPackageData(mode: CredentialMissingMode): boolean {
	return mode === 'create-with-values';
}

/** Package consumer IDs that depend on one of the given credentials. */
export function consumersBlockedByCredentials(
	requirements: PackageCredentialRequirement[] | undefined,
	sourceIds: ReadonlySet<string>,
	kind: PackageRequirementConsumer['kind'],
): Set<string> {
	const blocked = new Set<string>();

	for (const requirement of requirements ?? []) {
		if (!sourceIds.has(requirement.id)) continue;

		for (const sourceId of getRequirementConsumerIds(requirement, kind)) {
			blocked.add(sourceId);
		}
	}

	return blocked;
}
