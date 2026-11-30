import type { Principal } from '@n8n/permissions';
import { createHash } from 'node:crypto';

/**
 * The person who uses a published app. A `user` is an n8n user. An `external` visitor signed in
 * with the app's OIDC provider and has no row in the `user` table.
 */
export type AppVisitor = {
	kind: 'user' | 'external';
	id: string;
	email: string | null;
	firstName: string | null;
	lastName: string | null;
	name: string | null;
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

/** An empty list allows every account. Otherwise the email must be verified and in a listed domain. */
export function isAllowedEmail(
	allowedDomains: string[],
	email: string | null,
	verified: boolean,
): boolean {
	if (allowedDomains.length === 0) return true;
	const domain = email?.split('@')[1];
	return verified && !!domain && allowedDomains.includes(domain);
}

export function refusedEmailMessage(allowedDomains: string[]): string {
	return `This account can't open this app. Only accounts from ${allowedDomains.join(', ')} can sign in.`;
}
