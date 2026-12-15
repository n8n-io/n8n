import '../../openapi-extend';

import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	addProjectMembersFieldDocs,
	projectMemberDocs,
	projectMemberFieldDocs,
	projectMemberListFieldDocs,
} from './project-member-public.openapi';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const projectMemberPublicSchema = z
	.object({
		id: z.string().openapi(projectMemberFieldDocs.id),
		email: z.string().openapi(projectMemberFieldDocs.email),
		firstName: z.string().nullable().openapi(projectMemberFieldDocs.firstName),
		lastName: z.string().nullable().openapi(projectMemberFieldDocs.lastName),
		createdAt: isoDateTime().openapi(projectMemberFieldDocs.createdAt),
		updatedAt: isoDateTime().openapi(projectMemberFieldDocs.updatedAt),
		role: z.string().nullable().openapi(projectMemberFieldDocs.role),
	})
	.openapi(projectMemberDocs);

export class ProjectMemberPublicDto extends Z.class(projectMemberPublicSchema.shape) {}

export class ProjectMemberListPublicDto extends Z.class({
	data: z.array(projectMemberPublicSchema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable().openapi(projectMemberListFieldDocs.nextCursor),
}) {}

export class ListProjectMembersQueryPublicDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

const projectMemberRoleSchema = z.string().min(1).openapi(addProjectMembersFieldDocs.role);

export class AddProjectMembersPublicDto extends Z.class({
	relations: z
		.array(
			z.object({
				userId: z.string().min(1).openapi(addProjectMembersFieldDocs.userId),
				role: projectMemberRoleSchema,
			}),
		)
		.max(ARRAY_MAX_LENGTH)
		.min(1)
		.openapi(addProjectMembersFieldDocs.relations),
}) {}

export class ChangeProjectMemberRolePublicDto extends Z.class({
	role: projectMemberRoleSchema,
}) {}
