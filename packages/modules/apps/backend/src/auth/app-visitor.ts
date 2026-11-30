import type { Principal } from '@n8n/permissions';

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
