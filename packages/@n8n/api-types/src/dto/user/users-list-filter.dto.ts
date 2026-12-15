import { jsonParse } from 'n8n-workflow';
import { z } from 'zod';

import { Z } from '../../zod-class';
import { booleanFromString } from '../../schemas/boolean-from-string';
import { createTakeValidator, paginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const USERS_LIST_SORT_OPTIONS = [
	'firstName:asc',
	'firstName:desc',
	'lastName:asc',
	'lastName:desc',
	'email:asc',
	'email:desc',
	'role:asc', // ascending order by role is Owner, Admin, Member
	'role:desc',
	'mfaEnabled:asc',
	'mfaEnabled:desc',
	'lastActiveAt:asc',
	'lastActiveAt:desc',
] as const;

export type UsersListSortOptions = (typeof USERS_LIST_SORT_OPTIONS)[number];

const usersListSortByValidator = z
	.array(
		z.enum(USERS_LIST_SORT_OPTIONS, {
			message: `sortBy must be one of: ${USERS_LIST_SORT_OPTIONS.join(', ')}`,
		}),
	)
	.max(ARRAY_MAX_LENGTH)
	.optional();

const userSelectSchema = z
	.array(z.enum(['id', 'firstName', 'lastName', 'email', 'disabled', 'mfaEnabled', 'role']))
	.max(ARRAY_MAX_LENGTH);

/**
 * Account status of a user in the users list.
 * - `active`: the user can sign in.
 * - `deactivated`: an admin or the identity provider disabled the user.
 */
export const USERS_LIST_STATUSES = ['active', 'deactivated'] as const;

export type UsersListStatus = (typeof USERS_LIST_STATUSES)[number];

const userFilterSchema = z.object({
	ids: z.array(z.string()).max(ARRAY_MAX_LENGTH).optional(),
	isOwner: z.boolean().optional(),
	scope: z.enum(['nodeTypePolicy:manage', 'credentialTypePolicy:manage']).optional(),
	firstName: z.string().optional(),
	lastName: z.string().optional(),
	email: z.string().optional(),
	mfaEnabled: z.boolean().optional(),
	fullText: z.string().optional(), // Full text search across firstName, lastName, and email
	isPending: z.boolean().optional(),
	projectId: z.string().optional(),
	status: z.enum(USERS_LIST_STATUSES).optional(),
});

const filterValidatorSchema = z
	.string()
	.optional()
	.transform((val, ctx) => {
		if (!val) return undefined;
		try {
			const parsed: unknown = jsonParse(val);
			try {
				return userFilterSchema.parse(parsed);
			} catch (e) {
				ctx.addIssue({
					code: 'custom',
					message: 'Invalid filter fields',
					path: ['filter'],
				});
				return z.NEVER;
			}
		} catch (e) {
			ctx.addIssue({
				code: 'custom',
				message: 'Invalid filter format',
				path: ['filter'],
			});
			return z.NEVER;
		}
	})
	.optional();

const userExpandSchema = z.array(z.enum(['projectRelations'])).max(ARRAY_MAX_LENGTH);

export class UsersListFilterDto extends Z.class({
	...paginationSchema,
	take: createTakeValidator(50, true), // Limit to 50 items per page, and allow infinity for pagination
	select: userSelectSchema.optional(),
	filter: filterValidatorSchema.optional(),
	expand: userExpandSchema.optional(),
	// Default sort order is role:asc, secondary sort criteria is name:asc
	sortBy: usersListSortByValidator,
	// Adds `statusCounts` to the response. Only callers with `user:create` can ask for it.
	includeStatusCounts: booleanFromString.optional(),
}) {}
