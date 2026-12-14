import { z } from 'zod';
import { isoDateTime } from './iso-date-time.schema';

export const appNameSchema = z.string().trim().min(1).max(128);

export const appNamespaceSchema = z
	.string()
	.trim()
	.min(1)
	// max subdomain length minus length of `--preview`
	.max(54)
	.regex(
		/^[a-z0-9]+(-[a-z0-9]+)*$/,
		'Use lowercase letters, numbers, and single hyphens between them.',
	);

export const appVersionNameSchema = z.string().trim().min(1).max(128);

export const appVersionDescriptionSchema = z.string().trim().max(2000);

export const appVisibilitySchema = z.enum(['project', 'instance']);
export type AppVisibility = z.infer<typeof appVisibilitySchema>;

export const appBuildStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type AppBuildStatus = z.infer<typeof appBuildStatusSchema>;

export const appSchema = z.object({
	id: z.guid(),
	projectId: z.string(),
	name: appNameSchema,
	namespace: appNamespaceSchema,
<<<<<<< HEAD
	visibility: appVisibilitySchema,
	draftVersionId: z.string().uuid().nullable(),
	publishedVersionId: z.string().uuid().nullable(),
	publishedUrl: z.string().url().nullable(),
	createdAt: z.string().datetime(),
	updatedAt: z.string().datetime(),
=======
	draftVersionId: z.guid().nullable(),
	publishedVersionId: z.guid().nullable(),
	publishedUrl: z.url().nullable(),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
});
export type AppResponse = z.infer<typeof appSchema>;

export const appVersionSchema = z.object({
	id: z.guid(),
	appId: appSchema.shape.id,
	label: z.string().max(255).nullable(),
	description: z.string().nullable(),
	sourceArtifactId: z.number().int().positive(),
	bundleArtifactId: z.number().int().positive().nullable(),
	buildStatus: appBuildStatusSchema,
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});
export type AppVersionResponse = z.infer<typeof appVersionSchema>;

<<<<<<< HEAD
export const appPreviewResponseSchema = z.object({ url: z.string().url() });
=======
export const appPreviewResponseSchema = z.object({
	url: z.url(),
	authorizeUrl: z.url(),
});
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
export type AppPreviewResponse = z.infer<typeof appPreviewResponseSchema>;

export const APP_INSPECTOR_MESSAGE_SOURCE = 'n8n-app-inspector';

export const appPreviewElementSchema = z.object({
	route: z.string().max(500).optional(),
	tagName: z.string().min(1).max(50),
	text: z.string().max(200).optional(),
	selector: z.string().max(500).optional(),
});
export type AppPreviewElement = z.infer<typeof appPreviewElementSchema>;

export const appInspectorEventSchema = z.discriminatedUnion('type', [
	z.object({
		source: z.literal(APP_INSPECTOR_MESSAGE_SOURCE),
		type: z.literal('inspect:selected'),
		element: appPreviewElementSchema,
	}),
	z.object({
		source: z.literal(APP_INSPECTOR_MESSAGE_SOURCE),
		type: z.literal('inspect:cancelled'),
	}),
]);
export type AppInspectorEvent = z.infer<typeof appInspectorEventSchema>;

export const appBuildResponseSchema = z.object({
	versionId: z.guid(),
	status: appBuildStatusSchema,
	attempts: z.number().int().nonnegative(),
	statusUpdatedAt: isoDateTime().nullable(),
	diagnostics: z
		.object({
			stage: z.enum(['source', 'sandbox', 'install', 'build', 'validate', 'store']),
			message: z.string(),
			log: z.string(),
		})
		.optional(),
});
export type AppBuildResponse = z.infer<typeof appBuildResponseSchema>;

export const appListSchema = z.object({
	data: z.array(appSchema),
	count: z.number().int().nonnegative(),
});
export type AppListResponse = z.infer<typeof appListSchema>;
