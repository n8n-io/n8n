import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	installCommunityPackageFieldDocs,
	installCommunityPackageResponseFieldDocs,
	updateCommunityPackageFieldDocs,
} from './community-package-public.openapi';
import { packagePolicyRestrictionsSchema } from './package-policy-restrictions';
import { Z } from '../../zod-class';

const installedNodePublicSchema = z
	.object({
		name: z.string().optional(),
		type: z.string().optional(),
		latestVersion: z.number().optional(),
	})
	.loose();

export const communityPackagePublicSchema = z.object({
	packageName: z.string().meta({ description: 'npm package name' }),
	installedVersion: z.string().meta({ description: 'Currently installed version' }),
	authorName: z.string().optional().meta({ description: 'Package author name' }),
	authorEmail: z.string().optional().meta({ description: 'Package author email' }),
	installedNodes: z
		.array(installedNodePublicSchema)
		.meta({ description: 'Nodes included in this package' }),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
	updateAvailable: z
		.string()
		.optional()
		.meta({ description: 'Version available for update, if any' }),
	failedLoading: z.boolean().optional().meta({ description: 'Whether the package failed to load' }),
});

export type CommunityPackagePublic = z.infer<typeof communityPackagePublicSchema>;

export class CommunityPackagePublicDto extends Z.class(communityPackagePublicSchema.shape) {}

export const installCommunityPackageResponsePublicSchema = communityPackagePublicSchema.extend({
	policyRestrictions: packagePolicyRestrictionsSchema
		.optional()
		.meta(installCommunityPackageResponseFieldDocs.policyRestrictions),
});

export type InstallCommunityPackageResponsePublic = z.infer<
	typeof installCommunityPackageResponsePublicSchema
>;

export class InstallCommunityPackageResponsePublicDto extends Z.class(
	installCommunityPackageResponsePublicSchema.shape,
) {}

export class CommunityPackageListPublicDto extends Z.array(communityPackagePublicSchema) {}

export class ListCommunityPackagesQueryDto extends Z.class({}, { strict: true }) {}

export class InstallCommunityPackagePublicDto extends Z.class({
	name: z.string().meta(installCommunityPackageFieldDocs.name),
	version: z.string().optional().meta(installCommunityPackageFieldDocs.version),
}) {}

export class UpdateCommunityPackagePublicDto extends Z.class({
	version: z.string().optional().meta(updateCommunityPackageFieldDocs.version),
}) {}
