import '../../openapi-extend';

import { z } from 'zod';

import { n8nIdSchema } from '../../schemas/id.schema';
import { Z } from '../../zod-class';
import {
	confirmPromoteMissingDependenciesSchema,
	expectedPreviewRevisionSchema,
	promotionCommitMessageSchema,
	promotionSelectedIdsSchema,
} from './promotion-common.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

/**
 * A Promote always writes the project itself, so a request without workflows, folders and
 * credentials promotes only the project.
 */
export const promoteRequestSchema = z.object({
	workflowIds: promotionSelectedIdsSchema('workflowIds'),
	folderIds: promotionSelectedIdsSchema('folderIds').openapi({
		description:
			'Folders of the project to promote. Promote writes a selected folder with its current name and place, even when it is empty.',
	}),
	credentialIds: promotionSelectedIdsSchema('credentialIds').openapi({
		description:
			'Credentials that the project owns, to promote without a selected workflow that uses them. Promote writes a credential under the folder of its owner project. It never writes secret values.',
	}),
	commitMessage: promotionCommitMessageSchema,
	expectedPreviewRevision: expectedPreviewRevisionSchema,
	confirmMissingDependencies: confirmPromoteMissingDependenciesSchema,
});

export type PromoteRequest = z.infer<typeof promoteRequestSchema>;

/** Request body for the project-scoped selective promote endpoint. */
export class PromoteSelectionRequestDto extends Z.class(promoteRequestSchema.shape, {
	strict: true,
}) {}

/** Meta.code on 400 responses when selective push includes cross-project moved workflows. */
export const PROMOTIONS_WORKFLOWS_MOVED_CROSS_PROJECT_CODE =
	'promotions-workflows-moved-cross-project' as const;

export const promotionsWorkflowsMovedCrossProjectMetaSchema = z.object({
	code: z.literal(PROMOTIONS_WORKFLOWS_MOVED_CROSS_PROJECT_CODE),
	workflowIds: z.array(n8nIdSchema).max(ARRAY_MAX_LENGTH).min(1),
});

export type PromotionsWorkflowsMovedCrossProjectMeta = z.infer<
	typeof promotionsWorkflowsMovedCrossProjectMetaSchema
>;

export function parsePromotionsWorkflowsMovedCrossProjectMeta(
	meta: unknown,
): PromotionsWorkflowsMovedCrossProjectMeta | undefined {
	const parsed = promotionsWorkflowsMovedCrossProjectMetaSchema.safeParse(meta);
	return parsed.success ? parsed.data : undefined;
}
