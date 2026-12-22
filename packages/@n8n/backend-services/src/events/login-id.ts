import type { OperationContext } from '@n8n/db';

/**
 * The login of a service account, for audit events. A login id is unique only in its source.
 * `loginSourceId` is the id of a trusted source, not an issuer URL. An admin can change the
 * issuer of a source, so one source id can cover more than one issuer over time. The audit
 * events `trusted-source-updated` and `trusted-source-deleted` name the id and the issuer.
 */
export type LoginRef = { loginId?: string; loginSourceId?: string };

/**
 * For people and outside a request, `loginId` is undefined and there is no source key.
 * A source never comes without a login.
 */
export function loginOf(ctx: OperationContext | undefined): LoginRef {
	const security = ctx?.security;
	const loginId = security?.subIdentityId;
	const loginSourceId = security?.subjectClaim?.sourceId;

	return loginId !== undefined && typeof loginSourceId === 'string'
		? { loginId, loginSourceId }
		: { loginId };
}
