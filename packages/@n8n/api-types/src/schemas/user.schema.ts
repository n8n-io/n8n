import { projectRoleSchema } from '@n8n/permissions';
import { z } from 'zod';

import { projectIconSchema } from './project.schema';
import { userSettingsSchema } from './user-settings.schema';
import { ARRAY_MAX_LENGTH } from './array-limits';

export const ROLE = {
	Owner: 'global:owner',
	Member: 'global:member',
	Admin: 'global:admin',
	ChatUser: 'global:chatUser',
	Default: 'default', // default user with no email when setting up instance
} as const;

export type Role = (typeof ROLE)[keyof typeof ROLE];

// A user's global role: either 'default' or a namespaced slug like 'global:owner'.
export const roleSchema = z.string().regex(/^(global:.+|default)$/);

export const userProjectSchema = z.object({
	id: z.string(),
	role: projectRoleSchema,
	name: z.string(),
	icon: projectIconSchema.nullable().optional(),
});

export const userBaseSchema = z.object({
	id: z.string(),
	firstName: z.string().nullable().optional(),
	lastName: z.string().nullable().optional(),
	email: z.email().nullable().optional(),
	role: roleSchema.optional(),
});

export const userDetailSchema = userBaseSchema.extend({
	isPending: z.boolean().optional(),
	isOwner: z.boolean().optional(),
	signInType: z.string().optional(),
	settings: userSettingsSchema.nullable().optional(),
	personalizationAnswers: z.object({}).loose().nullable().optional(),
	projectRelations: z.array(userProjectSchema).max(ARRAY_MAX_LENGTH).nullable().optional(),
	mfaEnabled: z.boolean().optional(),
	lastActiveAt: z.string().nullable().optional(),
	inviteAcceptUrl: z.string().optional(),
	isManagedByEnv: z.boolean().optional(),
	/** True when the user cannot sign in, for example after SCIM deprovisioning. */
	disabled: z.boolean().optional(),
});

/**
 * Number of users in each tab of the users list. The counts use every list
 * filter except the status filter, so the tab labels do not change when the
 * client switches tabs.
 */
export const usersListStatusCountsSchema = z.object({
	all: z.number(),
	active: z.number(),
	deactivated: z.number(),
});

export const usersListSchema = z.object({
	/** Number of users that match every filter. */
	count: z.number(),
	items: z.array(userDetailSchema).max(ARRAY_MAX_LENGTH),
	/** Only when the request sets `includeStatusCounts`. */
	statusCounts: usersListStatusCountsSchema.optional(),
});

export type User = z.infer<typeof userDetailSchema>;
export type UsersList = z.infer<typeof usersListSchema>;
export type UsersListStatusCounts = z.infer<typeof usersListStatusCountsSchema>;
export type UserProject = z.infer<typeof userProjectSchema>;
