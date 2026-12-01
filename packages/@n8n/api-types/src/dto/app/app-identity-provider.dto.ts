import {
	appIdentityProviderNameSchema,
	appIdentityProviderTypeSchema,
	appOidcClientIdSchema,
	appOidcClientSecretSchema,
	appOidcIssuerSchema,
} from '../../schemas/app-identity-provider.schema';
import { Z } from '../../zod-class';

export class CreateAppIdentityProviderDto extends Z.class(
	{
		name: appIdentityProviderNameSchema,
		type: appIdentityProviderTypeSchema,
		issuer: appOidcIssuerSchema,
		clientId: appOidcClientIdSchema,
		/** Omit for a public client. */
		clientSecret: appOidcClientSecretSchema.optional(),
	},
	{ strict: true },
) {}

/** Omit `clientSecret` to keep the stored secret. */
export class UpdateAppIdentityProviderDto extends Z.class(
	{
		name: appIdentityProviderNameSchema.optional(),
		issuer: appOidcIssuerSchema.optional(),
		clientId: appOidcClientIdSchema.optional(),
		clientSecret: appOidcClientSecretSchema.optional(),
	},
	{ strict: true },
) {}
