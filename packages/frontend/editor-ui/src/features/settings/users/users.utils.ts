import { ROLE, type ServiceAccountCreator } from '@n8n/api-types';
import type { IUser } from '@n8n/rest-api-client/api/users';
import type { ILogInStatus } from './users.types';

/*
	Utility functions used to handle users in n8n
*/

export const LOGIN_STATUS: { LoggedIn: ILogInStatus; LoggedOut: ILogInStatus } = {
	LoggedIn: 'LoggedIn', // Can be owner or member or default user
	LoggedOut: 'LoggedOut', // Can only be logged out if UM has been setup
};

export const isUserGlobalOwner = (user: IUser): boolean => user.role === ROLE.Owner;

/**
 * The name of the user who created a service account or a client secret: the full name, or the
 * email when the user has no name. Empty when n8n created it, or when the user was deleted.
 */
export function creatorName(creator: ServiceAccountCreator | null): string {
	if (!creator) return '';
	return [creator.firstName, creator.lastName].filter(Boolean).join(' ') || (creator.email ?? '');
}
