/**
 * Canonical, zero-DI immutable security context mirrored with structural field
 * parity across `n8n-workflow` and `@n8n/engine`.
 */

export type PrincipalKind = 'user' | 'agent' | 'workflow' | 'service' | 'external';

export interface PrincipalRef {
	readonly kind: PrincipalKind;
	readonly id: string;
	readonly issuer?: string;
}

export type AuthMethod =
	| 'session'
	| 'oauth2'
	| 'api-key'
	| 'service-account'
	| 'trusted-source'
	| 'external-broker'
	| 'system';

export type TrustSource = 'cp-sts' | 'local' | 'external-broker';

export interface RedactionPolicyRef {
	readonly version: 2;
	readonly production: boolean;
	readonly manual: boolean;
	readonly source: 'instance' | 'workflow' | 'inherited';
	/** Optional policy identifier metadata (e.g. from Track 4 agent policy packs). */
	readonly policyId?: string;
}

export interface ExecutionSecurityContext {
	readonly actor: PrincipalRef;
	readonly onBehalfOf?: PrincipalRef;
	readonly authMethod: AuthMethod;
	readonly projectId: string;
	readonly redactionFloor: RedactionPolicyRef;
	readonly trustSource: TrustSource;
}

export interface ChildSecurityContextInput {
	readonly projectId: string;
	readonly actor?: PrincipalRef;
	readonly redactionFloor: RedactionPolicyRef;
}

/**
 * Normalizes any supported `redactionFloor` representation (canonical v2 booleans,
 * Track 1 `RedactionPolicyRefV2`, or Track 4 `PolicyIdRedactionPolicyRef`) into
 * canonical `{ production, manual }` booleans. Fails closed (`{ production: true, manual: true }`)
 * on missing or unrecognized shapes.
 */
export function normalizeRedactionFloor(floor: unknown): { production: boolean; manual: boolean } {
	if (typeof floor !== 'object' || floor === null) {
		return { production: true, manual: true };
	}
	const record = floor as Record<string, unknown>;
	if (typeof record.production === 'boolean' && typeof record.manual === 'boolean') {
		const manual = record.manual;
		return { production: record.production || manual, manual };
	}
	if (record.enforcedByLicense === true || record.policy === 'all') {
		return { production: true, manual: true };
	}
	if (record.policy === 'production' || record.policy === 'non-manual') {
		return { production: true, manual: false };
	}
	if (record.policy === 'off' || record.policy === 'none') {
		return { production: false, manual: false };
	}
	if (typeof record.policyId === 'string') {
		const normalized = record.policyId.trim().toLowerCase();
		if (normalized === 'off' || normalized === 'none') {
			return { production: false, manual: false };
		}
		return { production: true, manual: true };
	}
	// Unknown or partial redaction floor shape: fail closed.
	return { production: true, manual: true };
}

/**
 * Evaluates whether a sealed `securityContext` requires redaction for `mode`.
 * Fails closed when `securityContext` or `redactionFloor` is missing/malformed.
 */
export function requiresRedactionForMode(securityContext: unknown, mode?: string): boolean {
	if (typeof securityContext !== 'object' || securityContext === null) {
		return true;
	}
	const candidate = securityContext as Record<string, unknown>;
	const rawFloor =
		candidate.redactionFloor !== undefined ? candidate.redactionFloor : candidate.redactionPolicy;
	const floor = normalizeRedactionFloor(rawFloor);
	return mode === 'manual' ? floor.manual : floor.production || floor.manual;
}

/**
 * Narrows a parent security context when crossing a sub-workflow or sub-agent
 * boundary. Always re-derives `projectId`, monotonically escalates
 * `redactionFloor`, clamps `manual => production`, and preserves `onBehalfOf`.
 */
export function deriveChildSecurityContext(
	parent: ExecutionSecurityContext,
	child: ChildSecurityContextInput,
): ExecutionSecurityContext {
	const parentFloor = normalizeRedactionFloor(parent.redactionFloor);
	const childFloor = normalizeRedactionFloor(child.redactionFloor);

	const manual = parentFloor.manual || childFloor.manual;
	const production = parentFloor.production || childFloor.production || manual;

	const parentRaised =
		(parentFloor.manual && !childFloor.manual) ||
		(parentFloor.production && !childFloor.production);

	// Prevent privilege escalation and issuer spoofing: a child context cannot
	// introduce a user principal or change the user's id or issuer.
	const parentUser =
		parent.onBehalfOf?.kind === 'user'
			? parent.onBehalfOf
			: parent.actor.kind === 'user'
				? parent.actor
				: undefined;
	const childActorHasInvalidFields =
		child.actor !== undefined &&
		(typeof child.actor.id !== 'string' ||
			child.actor.id.trim().length === 0 ||
			(child.actor.issuer !== undefined &&
				(typeof child.actor.issuer !== 'string' || child.actor.issuer.trim().length === 0)));
	const childRequestsForbiddenUser =
		child.actor?.kind === 'user' &&
		(parentUser === undefined ||
			child.actor.id !== parentUser.id ||
			child.actor.issuer !== parentUser.issuer);
	const effectiveChildActor =
		childActorHasInvalidFields || childRequestsForbiddenUser ? undefined : child.actor;

	const actor: PrincipalRef = effectiveChildActor
		? Object.freeze({ ...effectiveChildActor })
		: Object.freeze({ ...parent.actor });

	const onBehalfOf: PrincipalRef | undefined = parent.onBehalfOf
		? Object.freeze({ ...parent.onBehalfOf })
		: effectiveChildActor
			? Object.freeze({ ...parent.actor })
			: undefined;

	const trimmedChildProjectId = typeof child.projectId === 'string' ? child.projectId.trim() : '';
	const trimmedParentProjectId =
		typeof parent.projectId === 'string' ? parent.projectId.trim() : '';
	const projectId =
		trimmedChildProjectId.length > 0 ? trimmedChildProjectId : trimmedParentProjectId;

	return Object.freeze({
		actor,
		...(onBehalfOf ? { onBehalfOf } : {}),
		authMethod: parent.authMethod,
		projectId,
		redactionFloor: Object.freeze({
			version: 2,
			production,
			manual,
			source: parentRaised ? 'inherited' : child.redactionFloor.source,
		}),
		trustSource: parent.trustSource,
	});
}

const VALID_PRINCIPAL_KINDS = new Set<string>(['user', 'agent', 'workflow', 'service', 'external']);
const VALID_AUTH_METHODS = new Set<string>([
	'session',
	'oauth2',
	'api-key',
	'service-account',
	'trusted-source',
	'external-broker',
	'system',
]);
const VALID_TRUST_SOURCES = new Set<string>(['cp-sts', 'local', 'external-broker']);

function isPrincipalRef(value: unknown): value is PrincipalRef {
	if (typeof value !== 'object' || value === null || !Object.isFrozen(value)) return false;
	const candidate = value as Record<string, unknown>;
	return (
		typeof candidate.kind === 'string' &&
		VALID_PRINCIPAL_KINDS.has(candidate.kind) &&
		typeof candidate.id === 'string' &&
		candidate.id.trim().length > 0 &&
		(candidate.issuer === undefined ||
			(typeof candidate.issuer === 'string' && candidate.issuer.trim().length > 0))
	);
}

export function isExecutionSecurityContext(value: unknown): value is ExecutionSecurityContext {
	if (typeof value !== 'object' || value === null || !Object.isFrozen(value)) return false;
	const candidate = value as Record<string, unknown>;
	const floor = candidate.redactionFloor as Record<string, unknown> | undefined;
	return (
		isPrincipalRef(candidate.actor) &&
		(candidate.onBehalfOf === undefined || isPrincipalRef(candidate.onBehalfOf)) &&
		typeof candidate.authMethod === 'string' &&
		VALID_AUTH_METHODS.has(candidate.authMethod) &&
		typeof candidate.projectId === 'string' &&
		candidate.projectId.trim().length > 0 &&
		typeof candidate.trustSource === 'string' &&
		VALID_TRUST_SOURCES.has(candidate.trustSource) &&
		typeof floor === 'object' &&
		floor !== null &&
		Object.isFrozen(floor) &&
		floor.version === 2 &&
		typeof floor.production === 'boolean' &&
		typeof floor.manual === 'boolean' &&
		!(floor.manual && !floor.production) &&
		(floor.source === 'instance' || floor.source === 'workflow' || floor.source === 'inherited')
	);
}
