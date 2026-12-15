import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { booleanFromString } from '../../schemas/boolean-from-string';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class RolePublicDto extends Z.class({
	slug: z.string(),
	displayName: z.string(),
	description: z.string().nullable(),
	systemRole: z.boolean(),
	roleType: z.enum(['project', 'global']),
	scopes: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
}) {}

const roleGroupSchema = <T extends 'global' | 'project'>(roleType: T) =>
	RolePublicDto.schema.extend({
		roleType: z.literal(roleType),
		licensed: z.boolean(),
		usedByUsers: z.number().optional(),
		usedByProjects: z.number().optional(),
	});

export class RoleListPublicDto extends Z.class({
	global: z.array(roleGroupSchema('global')).max(ARRAY_MAX_LENGTH),
	project: z.array(roleGroupSchema('project')).max(ARRAY_MAX_LENGTH),
}) {}

export class RoleListQueryPublicDto extends Z.class({
	withUsageCount: booleanFromString.prefault('false'),
}) {}

export class RoleGetPublicDto extends RolePublicDto.extend({
	licensed: z.boolean(),
	usedByUsers: z.number().optional(),
	usedByProjects: z.number().optional(),
}) {}
