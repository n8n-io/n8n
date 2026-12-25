import { z } from 'zod';

import { Z } from '../../zod-class';

export const OIDC_PROMPT_VALUES = ['none', 'login', 'consent', 'select_account', 'create'] as const;

export class OidcConfigDto extends Z.class({
	clientId: z.string().min(1),
	clientSecret: z.string().min(1),
	discoveryEndpoint: z.url(),
	loginEnabled: z.boolean().prefault(false),
	prompt: z.enum(OIDC_PROMPT_VALUES).prefault('select_account'),
	authenticationContextClassReference: z.array(z.string()).prefault([]),
	additionalScopes: z.string().prefault(''),
	emailVerifiedRequired: z.boolean().optional(),
	rpInitiatedLogoutEnabled: z.boolean().prefault(false),
	/** The audience that triggers accept in an access token. Absent or empty means the client ID. */
	accessTokenAudience: z.string().trim().optional(),
	/** The access-token claim that identifies the user on triggers. Absent or empty means `sub`. */
	userClaim: z
		.string()
		.trim()
		.refine((value) => !value.startsWith('='), { message: 'must be a claim name' })
		.optional(),
}) {}
