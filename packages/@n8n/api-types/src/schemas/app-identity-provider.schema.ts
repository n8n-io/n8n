import { z } from 'zod';

/** Identity providers are set up once by an admin and reused by apps for sign-in. */
export const appIdentityProviderTypeSchema = z.enum(['oidc']);
export type AppIdentityProviderType = z.infer<typeof appIdentityProviderTypeSchema>;

export const appIdentityProviderNameSchema = z.string().trim().min(1).max(64);

export const appOidcIssuerSchema = z
	.string()
	.trim()
	.url()
	.refine((url) => url.startsWith('https://'), { message: 'must be an https URL' });

export const appOidcClientIdSchema = z.string().trim().min(1).max(512);

export const appOidcClientSecretSchema = z.string().min(1).max(2048);

/** What an app editor sees of a provider. */
export const appIdentityProviderSummarySchema = z.object({
	id: z.string().uuid(),
	name: appIdentityProviderNameSchema,
	type: appIdentityProviderTypeSchema,
});
export type AppIdentityProviderSummary = z.infer<typeof appIdentityProviderSummarySchema>;

/** What an admin sees of a provider. The response never contains the client secret. */
export const appIdentityProviderSchema = appIdentityProviderSummarySchema.extend({
	issuer: appOidcIssuerSchema,
	clientId: appOidcClientIdSchema,
	hasClientSecret: z.boolean(),
	usedByAppCount: z.number().int().nonnegative(),
	createdAt: z.string().datetime(),
	updatedAt: z.string().datetime(),
});
export type AppIdentityProviderResponse = z.infer<typeof appIdentityProviderSchema>;

export const appIdentityProviderListSchema = z.object({
	data: z.array(appIdentityProviderSchema),
	/** The redirect URL to register with each provider. It is the same for every provider. */
	redirectUrl: z.string().url(),
});
export type AppIdentityProviderListResponse = z.infer<typeof appIdentityProviderListSchema>;
