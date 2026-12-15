import '../../openapi-extend';

import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	installCommunityPackageFieldDocs,
	installCommunityPackageResponseFieldDocs,
	updateCommunityPackageFieldDocs,
} from './community-package-public.openapi';
import { packagePolicyRestrictionsSchema } from './package-policy-restrictions';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const installedNodePublicSchema = z
	.object({
		name: z.string().optional(),
		type: z.string().optional(),
		latestVersion: z.number().optional(),
	})
	.loose();

export const communityPackagePublicSchema = z.object({
	packageName: z.string().openapi({ description: 'npm package name' }),
	installedVersion: z.string().openapi({ description: 'Currently installed version' }),
	authorName: z.string().optional().openapi({ description: 'Package author name' }),
	authorEmail: z.string().optional().openapi({ description: 'Package author email' }),
	installedNodes: z
		.array(installedNodePublicSchema)
		.max(ARRAY_MAX_LENGTH)
		.openapi({ description: 'Nodes included in this package' }),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
	updateAvailable: z
		.string()
		.optional()
		.openapi({ description: 'Version available for update, if any' }),
	failedLoading: z
		.boolean()
		.optional()
		.openapi({ description: 'Whether the package failed to load' }),
});

export type CommunityPackagePublic = z.infer<typeof communityPackagePublicSchema>;

export class CommunityPackagePublicDto extends Z.class(communityPackagePublicSchema.shape) {}

export const installCommunityPackageResponsePublicSchema = communityPackagePublicSchema.extend({
	policyRestrictions: packagePolicyRestrictionsSchema
		.optional()
		.openapi(installCommunityPackageResponseFieldDocs.policyRestrictions),
});

export type InstallCommunityPackageResponsePublic = z.infer<
	typeof installCommunityPackageResponsePublicSchema
>;

export class InstallCommunityPackageResponsePublicDto extends Z.class(
	installCommunityPackageResponsePublicSchema.shape,
) {}

export class CommunityPackageListPublicDto extends Z.array(communityPackagePublicSchema, {
	max: ARRAY_MAX_LENGTH,
}) {}

export class ListCommunityPackagesQueryDto extends Z.class({}, { strict: true }) {}

export class InstallCommunityPackagePublicDto extends Z.class({
	name: z.string().openapi(installCommunityPackageFieldDocs.name),
	version: z.string().optional().openapi(installCommunityPackageFieldDocs.version),
}) {}

export class UpdateCommunityPackagePublicDto extends Z.class({
	version: z.string().optional().openapi(updateCommunityPackageFieldDocs.version),
}) {}
