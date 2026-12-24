import { z } from 'zod';

import { packagePolicyRestrictionsFieldDocs } from './community-package-public.openapi';

export const restrictedPackageTypeSchema = z.object({
	type: z.string().meta(packagePolicyRestrictionsFieldDocs.type),
	blockedOn: z.enum(['instance', 'projects']).meta(packagePolicyRestrictionsFieldDocs.blockedOn),
	optInAvailable: z.boolean().meta(packagePolicyRestrictionsFieldDocs.optInAvailable),
});

export const packagePolicyRestrictionsSchema = z.object({
	nodeTypes: z
		.array(restrictedPackageTypeSchema)
		.meta(packagePolicyRestrictionsFieldDocs.nodeTypes),
	credentialTypes: z
		.array(restrictedPackageTypeSchema)
		.meta(packagePolicyRestrictionsFieldDocs.credentialTypes),
});

export type RestrictedPackageType = z.infer<typeof restrictedPackageTypeSchema>;
export type PackagePolicyRestrictions = z.infer<typeof packagePolicyRestrictionsSchema>;
