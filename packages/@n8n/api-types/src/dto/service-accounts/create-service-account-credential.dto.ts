import { z } from 'zod';

import { Z } from '../../zod-class';

export class CreateServiceAccountCredentialDto extends Z.class({
	/** Tells the admin which integration uses the credential. */
	name: z.string().trim().min(1).max(128),
	/** The only type for now. n8n creates the secret; a user cannot choose it. */
	type: z.literal('client_secret').default('client_secret'),
	/** An ISO 8601 date-time. Without it, the credential stays valid until a revoke. */
	expiresAt: z.string().datetime({ offset: true }).optional(),
}) {}
