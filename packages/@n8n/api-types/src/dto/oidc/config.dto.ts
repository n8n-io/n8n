import { z } from 'zod';

import { Z } from '../../zod-class';

export const OIDC_PROMPT_VALUES = ['none', 'login', 'consent', 'select_account', 'create'] as const;

export class OidcConfigDto extends Z.class({
	// Empty: the login uses the client of the trusted source for this issuer.
	clientId: z.string().default(''),
	clientSecret: z.string().default(''),
	discoveryEndpoint: z.string().url(),
	loginEnabled: z.boolean().optional().default(false),
	prompt: z.enum(OIDC_PROMPT_VALUES).optional().default('select_account'),
	authenticationContextClassReference: z.array(z.string()).default([]),
	additionalScopes: z.string().default(''),
	emailVerifiedRequired: z.boolean().optional(),
	rpInitiatedLogoutEnabled: z.boolean().optional().default(false),
}) {}
