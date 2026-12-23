import { z } from 'zod';

import { contentImportPolicyResultSchema } from './content-import-policy-result.schema';
import { workflowPublishBlockedDetailsSchema } from '../workflow-publish-blocked-details';

const FileTypeSchema = z.enum([
	'credential',
	'workflow',
	'tags',
	'variables',
	'file',
	'folders',
	'project',
	'datatable',
]);
export const SOURCE_CONTROL_FILE_TYPE = FileTypeSchema.enum;

const FileStatusSchema = z.enum([
	'new',
	'modified',
	'deleted',
	'created',
	'renamed',
	'conflicted',
	'ignored',
	'staged',
	'unknown',
]);
export const SOURCE_CONTROL_FILE_STATUS = FileStatusSchema.enum;

/** The Environments version an instance shows: `v1` is source control, `v2` is promotions. */
const EnvironmentsVersionSchema = z.enum(['v1', 'v2']);
export const ENVIRONMENTS_VERSIONS = EnvironmentsVersionSchema.options;
export type EnvironmentsVersion = z.infer<typeof EnvironmentsVersionSchema>;

export type SourceControlledFileStatus = z.infer<typeof FileStatusSchema>;

export function isSourceControlledFileStatus(value: unknown): value is SourceControlledFileStatus {
	return FileStatusSchema.safeParse(value).success;
}

const FileLocationSchema = z.enum(['local', 'remote']);
export const SOURCE_CONTROL_FILE_LOCATION = FileLocationSchema.enum;

const ResourceOwnerSchema = z.object({
	type: z.enum(['personal', 'team']),
	projectId: z.string(),
	projectName: z.string(),
});

export const SourceControlledFileSchema = z.object({
	file: z.string(),
	id: z.string(),
	name: z.string(),
	type: FileTypeSchema,
	status: FileStatusSchema,
	location: FileLocationSchema,
	conflict: z.boolean(),
	updatedAt: z.string(),
	pushed: z.boolean().optional(),
	isLocalPublished: z.boolean().optional(),
	isRemoteArchived: z.boolean().optional(),
	parentFolderId: z.string().nullable().optional(),
	folderPath: z.array(z.string()).optional(),
	remoteFolderPath: z.array(z.string()).optional(),
	owner: ResourceOwnerSchema.optional(), // Resource owner can be a personal email or team information
	/** Name of the destination team. Null means the personal project of the user who pulls. */
	transferTo: z.string().nullable().optional(),
	publishingError: z.string().optional(),
	publishingErrorDetails: workflowPublishBlockedDetailsSchema.optional(),
	/** Pull status: what the policy preview found. Pull result: why the pull skipped the file. */
	contentImportPolicy: contentImportPolicyResultSchema.optional(),
});

export type SourceControlledFile = z.infer<typeof SourceControlledFileSchema>;
