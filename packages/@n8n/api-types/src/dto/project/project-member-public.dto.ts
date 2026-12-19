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

export const projectMemberPublicSchema = z
	.object({
		id: z.string().meta(projectMemberFieldDocs.id),
		email: z.string().meta(projectMemberFieldDocs.email),
		firstName: z.string().nullable().meta(projectMemberFieldDocs.firstName),
		lastName: z.string().nullable().meta(projectMemberFieldDocs.lastName),
		createdAt: isoDateTime().meta(projectMemberFieldDocs.createdAt),
		updatedAt: isoDateTime().meta(projectMemberFieldDocs.updatedAt),
		role: z.string().nullable().meta(projectMemberFieldDocs.role),
	})
	.meta(projectMemberDocs);

export class ProjectMemberPublicDto extends Z.class(projectMemberPublicSchema.shape) {}

export class ProjectMemberListPublicDto extends Z.class({
	data: z.array(projectMemberPublicSchema),
	nextCursor: z.string().nullable().meta(projectMemberListFieldDocs.nextCursor),
}) {}

export class ListProjectMembersQueryPublicDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

const projectMemberRoleSchema = z.string().min(1).meta(addProjectMembersFieldDocs.role);

export class AddProjectMembersPublicDto extends Z.class({
	relations: z
		.array(
			z.object({
				userId: z.string().min(1).meta(addProjectMembersFieldDocs.userId),
				role: projectMemberRoleSchema,
			}),
		)
		.min(1)
		.meta(addProjectMembersFieldDocs.relations),
}) {}

export class ChangeProjectMemberRolePublicDto extends Z.class({
	role: projectMemberRoleSchema,
}) {}
