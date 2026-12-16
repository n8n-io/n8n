import type { SerializedCredential, SerializedCredentialData } from '@n8n/api-types';

import type {
	ImportBindingMap,
	CredentialConflictPolicy,
	CredentialPersonalRoute,
	CredentialMatchingMode,
	CredentialMissingMode,
} from '../../n8n-packages.types';
import type {
	PackageCredentialRequirement,
	PackageRequirementConsumer,
} from '../../spec/requirements.schema';
import type { AgentRequirementSource } from '../requirement-source';

/** A requirement enriched with the expression data the package bundles for it, when any. */
export type PlacedCredentialRequirement = PackageCredentialRequirement & {
	packageData?: SerializedCredentialData;
	packageDataIsComplete?: boolean;
	/** Package description. `null` clears it. Absent when the source did not export descriptions. */
	packageDescription?: string | null;
};

export interface CredentialReference {
	credentialId: string;
	credentialName?: string;
	credentialType?: string;
}

export interface WorkflowCredentialRequirement extends Required<CredentialReference> {
	workflowId: string;
}

export type CredentialRequirement =
	| WorkflowCredentialRequirement
	| (AgentRequirementSource & CredentialReference);

export type CredentialResolutionFailureKind =
	| 'not_found'
	| 'unknown_type'
	| 'source_not_found'
	| 'type_mismatch';

/**
 * Why the user cannot use a credential that a reference names by id, for `not_found`.
 * The matcher sets the first three reasons only for a user who can read all credentials.
 * - `not-on-instance`: no credential has the id.
 * - `access-required`: the credential exists, but it is not shared with the target project.
 * - `incompatible-usage-scope`: the credential exists, but it is not a project credential.
 * - `share-forbidden`: an earlier project of the package creates the credential. The import
 *   cannot share it with this project. Set for each user.
 */
export type CredentialNotFoundReason =
	| 'not-on-instance'
	| 'access-required'
	| 'incompatible-usage-scope'
	| 'share-forbidden';

export type CredentialResolutionFailure = {
	kind: CredentialResolutionFailureKind;
	/** For `not_found` of a credential the matcher looked up by id. */
	reason?: CredentialNotFoundReason;
	sourceId: string;
	name?: string;
	type?: string;
	targetId?: string;
	/** For `type_mismatch`: the credential type the package's workflow node requires. */
	expectedType?: string;
	/** For `type_mismatch`: the actual type of the resolved target credential. */
	actualType?: string;
	/**
	 * For `not_found` under `id-only`: a credential with the source id exists, but the project
	 * cannot use it. The import cannot create one with that id. Never reported.
	 */
	existsOnInstance?: boolean;
};

export interface CredentialResolution {
	successes: ImportBindingMap;
	failures: CredentialResolutionFailure[];
}

/** A package credential and the destination credential it resolves to. */
export interface CredentialMatch {
	sourceId: string;
	targetId: string;
	/** Destination credential name, for reporting. */
	targetName: string;
	usedBy: PackageRequirementConsumer[];
}

/**
 * A destination credential that the import can update, with the package payload for it. The
 * conflict policy decides the update of a matched credential. A selected credential is updated
 * under every policy. Holds no stored values: the write decrypts and merges again.
 */
export interface CredentialUpdateCandidate extends CredentialMatch {
	/** Stored type of the destination credential. An update never changes it. */
	targetType: string;
	/** Project on the `credential:owner` sharing of the destination credential. */
	ownerProjectId: string;
	/** Package credential name. */
	name: string;
	/** Package expression values. Absent when the package was exported without values. */
	data?: SerializedCredentialData;
	/** Package description. `null` clears it. Absent means the package does not decide it. */
	description?: string | null;
}

/** What the import does with the credentials that a selection names. It never creates one. */
export interface SelectedCredentialPlan {
	/** Source ids that the destination lacks. Each one blocks the import. */
	missing: string[];
	updates: CredentialUpdateCandidate[];
	unchanged: string[];
}

export interface CredentialImportPlan extends CredentialResolution {
	selected: SelectedCredentialPlan;
	stubIds: ImportBindingMap;
	/**
	 * Source ids in `stubIds` that an earlier project scope of the same package creates. This
	 * scope shares that credential with its project instead of creating another one.
	 */
	sharedStubIds?: ReadonlySet<string>;
	/** Matched credentials the conflict policy can update. Empty under `keep-existing`. */
	candidates: CredentialUpdateCandidate[];
	/** The candidates that `overwrite` would change. */
	updates: CredentialUpdateCandidate[];
	/** Matches in the update scope that the user cannot update, including selected credentials. */
	forbidden: CredentialMatch[];
}

/**
 * - `differs`: under `fail`, the package would change the destination credential.
 * - `divergent`: under `overwrite`, two or more package credentials with different
 *   payloads resolve to one destination credential.
 */
export interface CredentialConflict {
	kind: 'differs' | 'divergent';
	targetId: string;
	sourceIds: string[];
	/** Destination credential name. */
	name: string;
	usedBy: PackageRequirementConsumer[];
}

/**
 * A destination credential in the update scope that the importing user cannot update.
 * Blocks under `overwrite` and `fail`, also when it would not change: its stored values are
 * never read. A selected credential blocks under every policy.
 */
export type CredentialUpdateForbidden = Omit<CredentialConflict, 'kind'>;

/** Which matched destination credentials the conflict policy can update. */
export interface CredentialUpdateScope {
	/** Destination projects of the import. A credential owned by one of them is in scope. */
	projectIds: ReadonlySet<string>;
}

/** What binding wrote: the source → target map, and the credentials created for missing ones. */
export interface CredentialBindResult {
	bindings: ImportBindingMap;
	matched: string[];
	stubbed: string[];
	seeded: string[];
	incomplete: string[];
}

export interface CredentialApplyResult extends CredentialBindResult {
	/** Source ids whose destination credential this scope wrote under `overwrite`. */
	updated: string[];
}

export interface CredentialBindingRequest {
	requirements: PlacedCredentialRequirement[] | undefined;
	matchingMode: CredentialMatchingMode;
	missingMode: CredentialMissingMode;
	credentialBindings?: ImportBindingMap;
	conflictPolicy: CredentialConflictPolicy;
	/** Omitted means `allow`. */
	personalRoute?: CredentialPersonalRoute;
	/** Package credential files by credential id. Read only when the policy is not `keep-existing`. */
	packageCredentials?: ReadonlyMap<string, SerializedCredential>;
	updateScope: CredentialUpdateScope;
	/** Source ids of the credentials that can stay unresolved. Omitted means none. */
	allowUnresolvedIds?: ReadonlySet<string>;
	/** Package files of the credentials that a selection names, for the selected-credential step. */
	selectedCredentials?: SerializedCredential[];
}

export function createFailure(
	reference: PackageCredentialRequirement,
	kind: CredentialResolutionFailureKind,
): CredentialResolutionFailure {
	return {
		kind,
		sourceId: reference.id,
		name: reference.name,
		type: reference.type,
	};
}
