import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	deleteFolderQueryFieldDocs,
	folderContentCountFieldDocs,
	folderFieldDocs,
	folderListFieldDocs,
	folderListQueryFieldDocs,
	folderProjectFieldDocs,
	folderProjectIconOpenApi,
	folderProjectIdParamDocs,
	updateFolderFieldDocs,
} from './folder-public.openapi';
import {
	filterValidator,
	selectValidator,
	skipValidator,
	takeValidator,
	VALID_SORT_OPTIONS,
} from './list-folder-query.dto';
import {
	FOLDER_NAME_MAX_LENGTH,
	folderIdSchema,
	folderNameSchema,
} from '../../schemas/folder.schema';
import { nullableObjectGuardSchema } from '../../schemas/object-guard.schema';
import { projectTypeSchema, type ProjectIcon } from '../../schemas/project.schema';
import { Z, type DtoParseParams } from '../../zod-class';

/** `personal` is accepted next to a real id, so this cannot reuse `projectIdParamSchema`. */
export const folderProjectIdParamSchema = z.string().meta(folderProjectIdParamDocs);

const folderProjectPublicSchema = z.object({
	id: z.string().meta(folderProjectFieldDocs.id),
	name: z.string().meta(folderProjectFieldDocs.name),
	type: z.string().meta({ ...folderProjectFieldDocs.type, enum: [...projectTypeSchema.options] }),
	icon: nullableObjectGuardSchema<ProjectIcon>().meta(folderProjectIconOpenApi),
});

const folderParentPublicSchema = z.object({
	id: z.string().meta(folderFieldDocs.id),
	name: z.string().meta(folderFieldDocs.name),
	parentFolderId: z.string().nullable(),
});

const folderTagPublicSchema = z.object({
	id: z.string(),
	name: z.string(),
});

export const folderPublicSchema = z.object({
	id: z.string().meta(folderFieldDocs.id),
	name: z.string().optional().meta(folderFieldDocs.name),
	parentFolderId: z.string().nullable().optional().meta(folderFieldDocs.parentFolderId),
	createdAt: isoDateTime().optional().meta(folderFieldDocs.createdAt),
	updatedAt: isoDateTime().optional().meta(folderFieldDocs.updatedAt),
	homeProject: folderProjectPublicSchema.optional(),
	parentFolder: folderParentPublicSchema.nullable().optional(),
	tags: z.array(folderTagPublicSchema).optional(),
	workflowCount: z.number().optional().meta(folderFieldDocs.workflowCount),
	subFolderCount: z.number().optional().meta(folderFieldDocs.subFolderCount),
	path: z.array(z.string()).optional().meta(folderFieldDocs.path),
});

export type FolderPublic = z.infer<typeof folderPublicSchema>;

export class FolderPublicDto extends Z.class(folderPublicSchema.shape) {}

export class FolderListPublicDto extends Z.class({
	count: z.number().int().meta(folderListFieldDocs.count),
	data: z.array(folderPublicSchema),
}) {}

export class ListFoldersQueryPublicDto extends Z.class(
	{
		filter: filterValidator.meta(folderListQueryFieldDocs.filter),
		select: selectValidator.meta(folderListQueryFieldDocs.select),
		sortBy: z
			.enum(VALID_SORT_OPTIONS, {
				message: `must be equal to one of the allowed values: ${VALID_SORT_OPTIONS.join(', ')}`,
			})
			.optional()
			.meta(folderListQueryFieldDocs.sortBy),
		skip: skipValidator.meta(folderListQueryFieldDocs.skip),
		take: takeValidator.meta(folderListQueryFieldDocs.take),
	},
	{ strict: true },
) {}

const folderCorePublicShape = {
	id: z.string().meta(folderFieldDocs.id),
	name: z.string().meta(folderFieldDocs.name),
	parentFolderId: z.string().nullable().meta(folderFieldDocs.parentFolderId),
	createdAt: isoDateTime().meta(folderFieldDocs.createdAt),
	updatedAt: isoDateTime().meta(folderFieldDocs.updatedAt),
};

export class UpdatedFolderPublicDto extends Z.class(folderCorePublicShape, { strict: true }) {}

export class FolderDetailsPublicDto extends Z.class({
	...folderCorePublicShape,
	totalSubFolders: z.number().int().meta(folderContentCountFieldDocs.totalSubFolders),
	totalWorkflows: z.number().int().meta(folderContentCountFieldDocs.totalWorkflows),
}) {}

const updateFolderPublicSchema = z
	.object({
		name: folderNameSchema.optional().meta({
			...updateFolderFieldDocs.name,
			maxLength: FOLDER_NAME_MAX_LENGTH,
		}),
		parentFolderId: folderIdSchema.optional().meta(updateFolderFieldDocs.parentFolderId),
	})
	.strict()
	.refine(({ name, parentFolderId }) => name !== undefined || parentFolderId !== undefined, {
		message: 'At least one field is required',
	})
	.meta({ minProperties: 1 });

type UpdateFolderPublic = z.infer<typeof updateFolderPublicSchema>;

export class UpdateFolderPublicDto implements UpdateFolderPublic {
	name?: string;

	parentFolderId?: string;

	static schema = updateFolderPublicSchema;

	constructor(data: UpdateFolderPublic) {
		Object.assign(this, updateFolderPublicSchema.parse(data));
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return updateFolderPublicSchema.safeParse(data, params);
	}

	static parse(data: unknown) {
		return updateFolderPublicSchema.parse(data);
	}
}

export class DeleteFolderQueryPublicDto extends Z.class(
	{
		transferToFolderId: folderIdSchema
			.min(1, 'must not be empty')
			.optional()
			.meta(deleteFolderQueryFieldDocs.transferToFolderId),
	},
	{ strict: true },
) {}

export class CreateFolderPublicDto extends Z.class(
	{
		name: folderNameSchema.meta({
			...folderFieldDocs.name,
			maxLength: FOLDER_NAME_MAX_LENGTH,
		}),
		parentFolderId: folderIdSchema.optional().meta(folderFieldDocs.parentFolderId),
	},
	{ strict: true },
) {}

// Own class so create does not share UpdatedFolderPublicDto's OpenAPI component.
export class CreatedFolderPublicDto extends Z.class(folderCorePublicShape, { strict: true }) {}
