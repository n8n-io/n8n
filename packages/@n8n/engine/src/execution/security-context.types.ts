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
	const manual = parent.redactionFloor.manual || child.redactionFloor.manual;
	const production = parent.redactionFloor.production || child.redactionFloor.production || manual;

	const parentRaised =
		(parent.redactionFloor.manual && !child.redactionFloor.manual) ||
		(parent.redactionFloor.production && !child.redactionFloor.production);

	// Prevent privilege escalation: a child context cannot introduce or switch
	// to a user principal that does not match the parent's user identity.
	const parentUserId =
		parent.onBehalfOf?.kind === 'user'
			? parent.onBehalfOf.id
			: parent.actor.kind === 'user'
				? parent.actor.id
				: undefined;
	const childRequestsForbiddenUser =
		child.actor?.kind === 'user' && (parentUserId === undefined || child.actor.id !== parentUserId);
	const effectiveChildActor = childRequestsForbiddenUser ? undefined : child.actor;

	const actor: PrincipalRef = effectiveChildActor
		? Object.freeze({ ...effectiveChildActor })
		: Object.freeze({ ...parent.actor });

	const onBehalfOf: PrincipalRef | undefined = parent.onBehalfOf
		? Object.freeze({ ...parent.onBehalfOf })
		: effectiveChildActor
			? Object.freeze({ ...parent.actor })
			: undefined;

	return Object.freeze({
		actor,
		...(onBehalfOf ? { onBehalfOf } : {}),
		authMethod: parent.authMethod,
		projectId: child.projectId,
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
