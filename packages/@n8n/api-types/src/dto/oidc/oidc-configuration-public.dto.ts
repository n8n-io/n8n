import { z } from 'zod';

import { OIDC_PROMPT_VALUES } from './config.dto';
import {
	oidcConfigurationFieldDocs,
	oidcConfigurationUpdateFieldDocs,
} from './oidc-configuration-public.openapi';
import { Z } from '../../zod-class';

export const oidcConfigurationPublicSchema = z
	.object({
		clientId: z.string().meta(oidcConfigurationFieldDocs.clientId),
		clientSecret: z.string().meta(oidcConfigurationFieldDocs.clientSecret),
		discoveryEndpoint: z.string().meta(oidcConfigurationFieldDocs.discoveryEndpoint),
		loginEnabled: z.boolean().meta(oidcConfigurationFieldDocs.loginEnabled),
		prompt: z.enum(OIDC_PROMPT_VALUES).meta(oidcConfigurationFieldDocs.prompt),
		authenticationContextClassReference: z
			.array(z.string())
			.meta(oidcConfigurationFieldDocs.authenticationContextClassReference),
		additionalScopes: z.string().meta(oidcConfigurationFieldDocs.additionalScopes),
		emailVerifiedRequired: z.boolean().meta(oidcConfigurationFieldDocs.emailVerifiedRequired),
		rpInitiatedLogoutEnabled: z.boolean().meta(oidcConfigurationFieldDocs.rpInitiatedLogoutEnabled),
	})
	.meta({ additionalProperties: false });

export class OidcConfigurationPublicDto extends Z.class(oidcConfigurationPublicSchema.shape) {
	static schema = oidcConfigurationPublicSchema;
}

const updateOidcConfigurationSchema = z
	.object({
		clientId: z.string().min(1).meta(oidcConfigurationFieldDocs.clientId),
		clientSecret: z.string().min(1).meta(oidcConfigurationUpdateFieldDocs.clientSecret),
		discoveryEndpoint: z.url().meta(oidcConfigurationFieldDocs.discoveryEndpoint),
		loginEnabled: z.boolean().meta(oidcConfigurationFieldDocs.loginEnabled),
		prompt: z.enum(OIDC_PROMPT_VALUES).meta(oidcConfigurationUpdateFieldDocs.prompt),
		authenticationContextClassReference: z
			.array(z.string())
			.meta(oidcConfigurationUpdateFieldDocs.authenticationContextClassReference),
		additionalScopes: z.string().meta(oidcConfigurationUpdateFieldDocs.additionalScopes),
		emailVerifiedRequired: z.boolean().meta(oidcConfigurationFieldDocs.emailVerifiedRequired),
		rpInitiatedLogoutEnabled: z.boolean().meta(oidcConfigurationFieldDocs.rpInitiatedLogoutEnabled),
	})
	.strict()
	.meta({
		description:
			'Full OIDC SSO configuration to set. This is a full replacement: every writable field must be provided. Partial updates are rejected. Submit the redacted secret sentinel for `clientSecret` to keep the stored secret unchanged.',
	});

export class UpdateOidcConfigurationPublicDto extends Z.class(updateOidcConfigurationSchema.shape, {
	strict: true,
}) {
	static schema = updateOidcConfigurationSchema;
}
