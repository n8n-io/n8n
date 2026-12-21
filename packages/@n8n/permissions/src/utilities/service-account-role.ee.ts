import { GLOBAL_MEMBER_ROLE_SLUG, SERVICE_ACCOUNT_ALLOWED_SCOPES } from '../constants.ee';
import { isBuiltInRole } from '../roles/all-roles';

const allowed: ReadonlySet<string> = new Set(SERVICE_ACCOUNT_ALLOWED_SCOPES);

export type ServiceAccountRoleCheck =
	| { ok: true }
	| { ok: false; reason: 'built-in' }
	| { ok: false; reason: 'scopes'; scopes: string[] };

/** A service account holds the member role, or a custom role with allowed scopes only. */
export function checkServiceAccountRole(role: {
	slug: string;
	scopes: string[];
}): ServiceAccountRoleCheck {
	if (isBuiltInRole(role.slug)) {
		return role.slug === GLOBAL_MEMBER_ROLE_SLUG ? { ok: true } : { ok: false, reason: 'built-in' };
	}
	const scopes = role.scopes.filter((scope) => !allowed.has(scope));
	return scopes.length === 0 ? { ok: true } : { ok: false, reason: 'scopes', scopes };
}
