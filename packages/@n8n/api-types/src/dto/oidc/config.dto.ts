import { z } from 'zod';

import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const OIDC_PROMPT_VALUES = ['none', 'login', 'consent', 'select_account', 'create'] as const;

export class OidcConfigDto extends Z.class({
	clientId: z.string().min(1),
	clientSecret: z.string().min(1),
	discoveryEndpoint: z.url(),
	loginEnabled: z.boolean().prefault(false),
	prompt: z.enum(OIDC_PROMPT_VALUES).prefault('select_account'),
	authenticationContextClassReference: z.array(z.string()).max(ARRAY_MAX_LENGTH).prefault([]),
	additionalScopes: z.string().prefault(''),
	emailVerifiedRequired: z.boolean().optional(),
	rpInitiatedLogoutEnabled: z.boolean().prefault(false),
}) {}
