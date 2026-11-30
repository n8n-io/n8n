import { z } from 'zod';

import {
	signSharedSecretToken,
	verifySharedSecretToken,
	type SharedSecretTokenSpec,
} from './shared-secret-token';

/** What an action token authorizes. Scoped, so a leaked token buys only one of them. */
export const ACTION_SCOPES = ['credentials:read', 'data-tables:use', 'workflows:resolve'] as const;

export type ActionScope = (typeof ACTION_SCOPES)[number];

/**
 * Deliberately the mirror image of the identity token's spec. The swapped
 * issuer and audience are what stop a token minted for CP → DP being replayed
 * at a control plane endpoint, and vice versa, even though both are signed with
 * the same shared secret.
 */
export const ACTION_TOKEN_SPEC: SharedSecretTokenSpec = Object.freeze({
	issuer: 'n8n-engine-dp',
	audience: 'n8n-cp',
	ttlSeconds: 60,
	clockToleranceSeconds: 30,
});

/** Optional execution and project binding carried on DP → CP action tokens. */
export interface ActionTokenBinding {
	readonly executionId?: string;
	readonly projectId?: string;
}

const actionClaimsSchema = z.object({
	scope: z.enum(ACTION_SCOPES),
	executionId: z.string().min(1).optional(),
	projectId: z.string().min(1).optional(),
	iat: z.number().int(),
	exp: z.number().int(),
});

/** Every rejection path throws this one type, so no caller learns which check failed. */
export class InvalidActionTokenError extends Error {}

/** Signs an action token {@link verifyActionToken} accepts. The DP → CP direction. */
export function mintActionToken(
	secret: string,
	scope: ActionScope,
	binding?: ActionTokenBinding,
): string {
	return signSharedSecretToken(ACTION_TOKEN_SPEC, secret, {
		scope,
		...(binding?.executionId ? { executionId: binding.executionId } : {}),
		...(binding?.projectId ? { projectId: binding.projectId } : {}),
	});
}

/**
 * Throws unless the token is trustworthy, carries `requiredScope`, and matches
 * any required `expectedBinding` (`executionId` / `projectId`). The secret is
 * read per call, and an unset or under-length one rejects everything.
 */
export function verifyActionToken(
	secret: string,
	token: string,
	requiredScope: ActionScope,
	expectedBinding?: ActionTokenBinding,
): void {
	const claims = verifySharedSecretToken(ACTION_TOKEN_SPEC, secret, token, actionClaimsSchema);
	if (claims?.scope !== requiredScope) throw new InvalidActionTokenError();
	if (expectedBinding?.executionId && claims.executionId !== expectedBinding.executionId) {
		throw new InvalidActionTokenError();
	}
	if (expectedBinding?.projectId && claims.projectId !== expectedBinding.projectId) {
		throw new InvalidActionTokenError();
	}
}
