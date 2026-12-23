import { isPerson, isServiceAccount, type User } from '@n8n/db';

import type { UserLike } from '@/types/user-like.types';

/**
 * The fields an event carries about an account. A service account has no email
 * or last name. It sends its name as `firstName`.
 */
export function toUserLike(user: User): UserLike & Pick<User, 'role'> {
	const { id, role } = user;

	// A plain `User` has the default `kind` of `person`, so only the class of the entity proves the kind.
	if (isPerson(user)) {
		const { email, firstName, lastName } = user;
		return { id, email, firstName, lastName, role, userKind: 'person' };
	}

	if (isServiceAccount(user)) {
		// A query builder can skip the `details` join. The event must still go out.
		return { id, firstName: user.details?.name, role, userKind: 'service' };
	}

	return { id, role };
}
