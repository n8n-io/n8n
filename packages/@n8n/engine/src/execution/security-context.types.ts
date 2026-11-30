/**
 * Canonical, zero-DI immutable security context carried across Engine v1,
 * Engine v2, sub-workflows, and Agents.
 *
 * This module has zero runtime dependencies so `packages/@n8n/engine` remains
 * free of `@n8n/di`, TypeORM, Express, and AI libraries.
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

function normalizeRedactionFloor(floor: unknown): { production: boolean; manual: boolean } {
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
	if (record.policy === 'production') {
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
 * Narrows a parent security context when crossing a sub-workflow or sub-agent
 * boundary.
 *
 * Invariants:
 * - Always re-derives `projectId` from the child's owner project.
 * - Monotonically escalates `redactionFloor` (never weakens parent redaction).
 * - Clamps `manual => production` to preserve the strict redaction invariant.
 * - Preserves `onBehalfOf` when delegating to a child actor.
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

function isValidRedactionFloor(floor: unknown): boolean {
	if (typeof floor !== 'object' || floor === null || !Object.isFrozen(floor)) return false;
	const candidate = floor as Record<string, unknown>;
	if (candidate.version === 2) {
		return (
			typeof candidate.production === 'boolean' &&
			typeof candidate.manual === 'boolean' &&
			!(candidate.manual && !candidate.production) &&
			(candidate.source === 'instance' ||
				candidate.source === 'workflow' ||
				candidate.source === 'inherited')
		);
	}
	if (typeof candidate.policyId === 'string' && typeof candidate.version === 'string') {
		return candidate.policyId.trim().length > 0 && candidate.version.trim().length > 0;
	}
	return false;
}

export function isExecutionSecurityContext(value: unknown): value is ExecutionSecurityContext {
	if (typeof value !== 'object' || value === null || !Object.isFrozen(value)) return false;
	const candidate = value as Record<string, unknown>;
	return (
		isPrincipalRef(candidate.actor) &&
		(candidate.onBehalfOf === undefined || isPrincipalRef(candidate.onBehalfOf)) &&
		typeof candidate.authMethod === 'string' &&
		VALID_AUTH_METHODS.has(candidate.authMethod) &&
		typeof candidate.projectId === 'string' &&
		candidate.projectId.trim().length > 0 &&
		typeof candidate.trustSource === 'string' &&
		VALID_TRUST_SOURCES.has(candidate.trustSource) &&
		isValidRedactionFloor(candidate.redactionFloor)
	);
}
