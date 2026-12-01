import '../../openapi-extend';

import type { IConnections, INode, IWorkflowGroup } from 'n8n-workflow';
import { z } from 'zod';

import {
	connectionsOpenApi,
	workflowCreateFieldDocs,
	listParentFolderOpenApi,
	metaOpenApi,
	nodeGroupsOpenApi,
	nodesOpenApi,
	ownerUserIdOpenApi,
	parentFolderOpenApi,
	pinDataOpenApi,
	settingsOpenApi,
	staticDataOpenApi,
	workflowActiveDeprecationDocs,
} from './workflow-public.openapi';
import { nullableObjectGuardSchema, objectGuardSchema } from '../../schemas/object-guard.schema';
import { Z } from '../../zod-class';
import { projectPublicSchema } from '../project/project-public.dto';
import { tagPublicSchema } from '../tag/tag-public.dto';

// These fields can look different for every workflow, so we only check
// whether each one is the right basic type (a list or an object), not what's
// inside it. Checking more than that could reject real, already-saved
// workflows that were created before this check existed.
//
// `.openapi()` only describes the field in the published spec. It does not change what the check
// above accepts, so the docs can be exact while validation stays permissive.
const nodesPublicSchema = z
	.custom<INode[]>((value) => Array.isArray(value), { message: 'Nodes must be an array' })
	.openapi(nodesOpenApi);

const connectionsPublicSchema = objectGuardSchema<IConnections>(
	'Connections must be an object',
).openapi(connectionsOpenApi);

const nodeGroupsPublicSchema = z
	.custom<IWorkflowGroup[]>((value) => Array.isArray(value), {
		message: 'Node groups must be an array',
	})
	.openapi(nodeGroupsOpenApi);

const nullableObjectPublicSchema = nullableObjectGuardSchema<Record<string, unknown>>();

const settingsPublicSchema = nullableObjectPublicSchema.openapi(settingsOpenApi);

const staticDataPublicSchema = nullableObjectPublicSchema.openapi(staticDataOpenApi);

const pinDataPublicSchema = nullableObjectPublicSchema.openapi(pinDataOpenApi);

const metaPublicSchema = nullableObjectPublicSchema.openapi(metaOpenApi);

export const sharedWorkflowPublicSchema = z.object({
	role: z.string(),
	workflowId: z.string(),
	projectId: z.string(),
	project: projectPublicSchema,
	createdAt: z.string().datetime(),
	updatedAt: z.string().datetime(),
});

const workflowPublishHistoryPublicSchema = z.object({
	id: z.number(),
	workflowId: z.string(),
	versionId: z.string().nullable(),
	event: z.enum(['activated', 'deactivated']),
	userId: z.string().nullable(),
	createdAt: z.string().datetime(),
});

export const activeWorkflowVersionPublicSchema = z.object({
	versionId: z.string(),
	workflowId: z.string(),
	nodes: nodesPublicSchema,
	connections: connectionsPublicSchema,
	nodeGroups: nodeGroupsPublicSchema,
	authors: z.string(),
	name: z.string().nullable(),
	description: z.string().nullable(),
	autosaved: z.boolean(),
	createdAt: z.string().datetime(),
	updatedAt: z.string().datetime(),
	workflowPublishHistory: z.array(workflowPublishHistoryPublicSchema),
});

export const workflowPublicSchema = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	active: z.boolean().openapi(workflowActiveDeprecationDocs),
	activeVersionId: z.string().nullable(),
	createdAt: z.string().datetime(),
	updatedAt: z.string().datetime(),
	isArchived: z.boolean(),
	versionId: z.string(),
	versionCounter: z.number(),
	sourceWorkflowId: z.string().nullable(),
	triggerCount: z.number(),
	ownerUserId: z.string().nullable().optional().openapi(ownerUserIdOpenApi),
	nodes: nodesPublicSchema,
	connections: connectionsPublicSchema,
	nodeGroups: nodeGroupsPublicSchema,
	settings: settingsPublicSchema,
	staticData: staticDataPublicSchema,
	pinData: pinDataPublicSchema.optional(),
	meta: metaPublicSchema,
	tags: z.array(tagPublicSchema).optional(),
	shared: z.array(sharedWorkflowPublicSchema),
	activeVersion: activeWorkflowVersionPublicSchema.nullable(),
});

export class WorkflowOwnerPublicDto extends Z.class(
	{ ownerUserId: z.string().uuid().nullable().openapi(ownerUserIdOpenApi) },
	{ strict: true },
) {}

export class WorkflowPublicDto extends Z.class(workflowPublicSchema.shape) {}

export const workflowParentFolderPublicSchema = z.object({
	id: z.string(),
	name: z.string(),
	parentFolderId: z.string().nullable(),
	createdAt: z.string().datetime(),
	updatedAt: z.string().datetime(),
});

export const workflowParentFolderRefPublicSchema = workflowParentFolderPublicSchema.pick({
	id: true,
});

export const createdWorkflowPublicSchema = workflowPublicSchema.extend({
	parentFolder: workflowParentFolderPublicSchema
		.nullable()
		.openapi(workflowCreateFieldDocs.parentFolder),
});

export class CreatedWorkflowPublicDto extends Z.class(createdWorkflowPublicSchema.shape) {}

export const retrievedWorkflowPublicSchema = workflowPublicSchema.extend({
	parentFolder: workflowParentFolderPublicSchema.nullable().openapi(parentFolderOpenApi),
});

export class RetrievedWorkflowPublicDto extends Z.class(retrievedWorkflowPublicSchema.shape) {}

export const workflowPublishPublicSchema = workflowPublicSchema.omit({ shared: true });

export class WorkflowPublishPublicDto extends Z.class(workflowPublishPublicSchema.shape) {}

// Update returns the publish history only when it re-published, so both shapes must pass.
export const updatedWorkflowActiveVersionPublicSchema = activeWorkflowVersionPublicSchema.extend({
	workflowPublishHistory: z.array(workflowPublishHistoryPublicSchema).optional(),
});

export const updatedWorkflowPublicSchema = workflowPublicSchema.omit({ shared: true }).extend({
	activeVersion: updatedWorkflowActiveVersionPublicSchema.nullable(),
});

export class UpdatedWorkflowPublicDto extends Z.class(updatedWorkflowPublicSchema.shape) {}

export const deletedWorkflowPublicSchema = workflowPublicSchema.extend({
	activeVersion: activeWorkflowVersionPublicSchema.nullable().optional(),
});

export class DeletedWorkflowPublicDto extends Z.class(deletedWorkflowPublicSchema.shape) {}

// The list query selects fewer columns than a single-workflow fetch, so these are absent from every
// item — adding them back makes the response fail its own validation.
export const workflowListItemSharedPublicSchema = sharedWorkflowPublicSchema.omit({
	project: true,
});

export const workflowListItemActiveVersionPublicSchema = activeWorkflowVersionPublicSchema.omit({
	workflowPublishHistory: true,
});

export const workflowListItemPublicSchema = workflowPublicSchema
	.omit({
		description: true,
		versionCounter: true,
		sourceWorkflowId: true,
		shared: true,
		activeVersion: true,
	})
	.extend({
		shared: z.array(workflowListItemSharedPublicSchema),
		activeVersion: workflowListItemActiveVersionPublicSchema.nullable(),
		parentFolder: workflowParentFolderRefPublicSchema
			.nullable()
			.optional()
			.openapi(listParentFolderOpenApi),
	});

export class WorkflowListPublicDto extends Z.class({
	data: z.array(workflowListItemPublicSchema),
	nextCursor: z.string().nullable(),
}) {}
