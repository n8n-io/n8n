import type { AppRuntimeMeResponse } from '@n8n/api-types';
import type { Principal } from '@n8n/permissions';
import { createHash } from 'node:crypto';

/**
 * The person who uses a published app. A `user` is an n8n user. An `external` visitor signed in
 * with the app's OIDC provider and has no row in the `user` table.
 */
export type AppVisitor = Omit<AppRuntimeMeResponse['user'], 'id'> & {
	/** The n8n user ID, or `oidc:<hash>`. `visitorKey` turns it into the ID the app sees. */
	id: string;
};

export function userVisitor(
	subject: Pick<Principal, 'id' | 'email' | 'firstName' | 'lastName'>,
): AppVisitor {
	const name = [subject.firstName, subject.lastName].filter(Boolean).join(' ');
	return {
		kind: 'user',
		id: subject.id,
		email: subject.email ?? null,
		firstName: subject.firstName ?? null,
		lastName: subject.lastName ?? null,
		name: name || null,
	};
}

/**
 * The visitor ID that the app and its workflows see: `n8n:<user ID>` for an n8n user, and
 * `oidc:<hash>` for an external visitor. The prefix names who signed the visitor in.
 */
export function visitorKey(visitor: Pick<AppVisitor, 'kind' | 'id'>): string {
	return visitor.kind === 'user' ? `n8n:${visitor.id}` : visitor.id;
}

/** The visitor ID of an external visitor. Hashed to the length of an n8n user ID. */
export function externalVisitorId(issuer: string, subject: string): string {
	return `oidc:${createHash('sha256').update(`${issuer}|${subject}`).digest('hex').slice(0, 31)}`;
}

/**
 * Shows an n8n editor to the app as an external visitor, so a preview sees the visitor the way
 * the published app does. The `n8n:` prefix keeps the ID apart from every provider subject.
 */
export function simulatedExternalVisitor(
	issuer: string,
	subject: Pick<Principal, 'id' | 'email' | 'firstName' | 'lastName'>,
): AppVisitor {
	return {
		...userVisitor(subject),
		kind: 'external',
		id: externalVisitorId(issuer, `n8n:${subject.id}`),
		email: subject.email?.toLowerCase() ?? null,
	};
}

/**
 * Every visitor needs a verified email, so a workflow can trust the email it gets. An empty
 * domain list allows every domain. Returns the reason for the visitor, or `null` when the
 * visitor can open the app.
 */
export function checkVisitorEmail(
	email: string | null,
	verified: boolean,
	{ provider, allowedDomains }: { provider: string; allowedDomains: string[] },
): string | null {
	if (!email) return `Your ${provider} account did not share an email address.`;
	if (!verified) {
		return `The email address of your ${provider} account is not verified. Verify it with ${provider} first.`;
	}
	const domain = email.split('@')[1];
	if (allowedDomains.length === 0 || (domain && allowedDomains.includes(domain))) return null;
	return `You signed in as ${email}. Only accounts from ${allowedDomains.join(', ')} can open this app.`;
}
