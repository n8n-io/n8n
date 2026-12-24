import { z } from 'zod';

import {
	securityPolicyFieldDocs,
	securityPolicyUpdateFieldDocs,
} from './security-policy-public.openapi';
import { redactionFloorSchema } from '../../redaction-enforcement-floor';
import { Z } from '../../zod-class';

const redactionEnforcementShape = {
	floor: redactionFloorSchema.meta(securityPolicyFieldDocs.redactionEnforcementFloor),
};

const redactionEnforcementPublicSchema = z
	.object(redactionEnforcementShape)
	.meta({ additionalProperties: false });

const redactionEnforcementUpdateSchema = z.object(redactionEnforcementShape).strict();

export const securityPolicyPublicSchema = z
	.object({
		personalSpacePublishing: z.boolean().meta(securityPolicyFieldDocs.personalSpacePublishing),
		personalSpaceSharing: z.boolean().meta(securityPolicyFieldDocs.personalSpaceSharing),
		publishedPersonalWorkflowsCount: z
			.number()
			.int()
			.meta(securityPolicyFieldDocs.publishedPersonalWorkflowsCount),
		sharedPersonalWorkflowsCount: z
			.number()
			.int()
			.meta(securityPolicyFieldDocs.sharedPersonalWorkflowsCount),
		sharedPersonalCredentialsCount: z
			.number()
			.int()
			.meta(securityPolicyFieldDocs.sharedPersonalCredentialsCount),
		redactionEnforcement: redactionEnforcementPublicSchema,
	})
	.meta({ additionalProperties: false });

export class SecurityPolicyPublicDto extends Z.class(securityPolicyPublicSchema.shape) {
	static schema = securityPolicyPublicSchema;
}

const usageCountUpdateSchema = z
	.number()
	.int()
	.optional()
	.meta(securityPolicyUpdateFieldDocs.usageCount);

const updateSecurityPolicySchema = z
	.object({
		personalSpacePublishing: z
			.boolean()
			.meta(securityPolicyUpdateFieldDocs.personalSpacePublishing),
		personalSpaceSharing: z.boolean().meta(securityPolicyUpdateFieldDocs.personalSpaceSharing),
		redactionEnforcement: redactionEnforcementUpdateSchema,
		publishedPersonalWorkflowsCount: usageCountUpdateSchema,
		sharedPersonalWorkflowsCount: usageCountUpdateSchema,
		sharedPersonalCredentialsCount: usageCountUpdateSchema,
	})
	.strict()
	.meta({
		description:
			'Full security policy. All writable fields must be provided; partial updates are not supported.',
	});

/**
 * Public API PUT body for the security policy group. Clients must send the full
 * writable configuration; partial updates are rejected. Mirrors the writable
 * subset of the internal security settings, validated with the same field
 * schemas so behaviour stays in sync.
 */
export class UpdateSecurityPolicyDto extends Z.class(updateSecurityPolicySchema.shape, {
	strict: true,
}) {
	static schema = updateSecurityPolicySchema;
}
