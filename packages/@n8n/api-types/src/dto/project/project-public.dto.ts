import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	createdProjectFieldDocs,
	createProjectFieldDocs,
	createProjectReadOnlyFieldDocs,
	projectFieldDocs,
	projectIconOpenApi,
	projectListFieldDocs,
} from './project-public.openapi';
import { n8nIdSchema } from '../../schemas/id.schema';
import { nullableObjectGuardSchema } from '../../schemas/object-guard.schema';
import {
	projectNameSchema,
	projectIconSchema,
	projectDescriptionSchema,
	projectCustomTelemetryTagsSchema,
	projectTypeSchema,
	type ProjectIcon,
} from '../../schemas/project.schema';
import { readOnlyPublicSchema } from '../../schemas/read-only-public.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

// `icon` is a JSON column, so a strict schema would strip a stored `color` and answer 500 for a
// legacy shape. Check only the basic type, and let `.meta()` document the shape.
const projectIconPublicSchema = nullableObjectGuardSchema<ProjectIcon>().meta(projectIconOpenApi);

const projectCustomTelemetryTagPublicSchema = z.object({
	key: z.string(),
	value: z.string(),
});

/** The project as the Public API publishes it, on its own routes and inside another resource. */
export const projectPublicSchema = z.object({
	id: z.string().meta(projectFieldDocs.id),
	name: z.string().meta(projectFieldDocs.name),
	type: projectTypeSchema.meta(projectFieldDocs.type),
	icon: projectIconPublicSchema,
	description: z.string().nullable().meta(projectFieldDocs.description),
	customTelemetryTags: z.array(projectCustomTelemetryTagPublicSchema),
	creatorId: z.string().nullable().meta(projectFieldDocs.creatorId),
	createdAt: isoDateTime().meta(projectFieldDocs.createdAt),
	updatedAt: isoDateTime().meta(projectFieldDocs.updatedAt),
});

export type ProjectPublic = z.infer<typeof projectPublicSchema>;

export class ProjectPublicDto extends Z.class(projectPublicSchema.shape) {}

export class ProjectListPublicDto extends Z.class({
	data: z.array(projectPublicSchema),
	nextCursor: z.string().nullable().meta(projectListFieldDocs.nextCursor),
}) {}

export class CreatedProjectPublicDto extends Z.class({
	...projectPublicSchema.shape,
	role: z.string().meta(createdProjectFieldDocs.role),
	scopes: z.array(z.string()).meta(createdProjectFieldDocs.scopes),
}) {}

export class CreateProjectPublicDto extends Z.class(
	{
		name: projectNameSchema.meta(projectFieldDocs.name),
		id: n8nIdSchema.optional().meta({
			description:
				'Project ID. The server generates an ID when omitted. An ID that is in use returns HTTP 409.',
			example: projectFieldDocs.id.example,
		}),
		icon: projectIconSchema.nullable().optional().meta(createProjectFieldDocs.icon),
		description: projectDescriptionSchema.nullable().optional().meta(projectFieldDocs.description),
		customTelemetryTags: projectCustomTelemetryTagsSchema
			.optional()
			.meta(createProjectFieldDocs.customTelemetryTags),
		type: readOnlyPublicSchema(createProjectReadOnlyFieldDocs.type),
	},
	{ strict: true },
) {}

export class UpdateProjectPublicDto extends Z.class(
	{
		name: projectNameSchema.meta(projectFieldDocs.name),
		id: readOnlyPublicSchema(createProjectReadOnlyFieldDocs.id),
		type: readOnlyPublicSchema(createProjectReadOnlyFieldDocs.type),
	},
	{ strict: true },
) {}

export class ListProjectsQueryPublicDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

export class DeleteProjectQueryPublicDto extends Z.class({}, { strict: true }) {}
