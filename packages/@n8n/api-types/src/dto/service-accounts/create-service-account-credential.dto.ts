import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { Z } from '../../zod-class';

export class CreateServiceAccountCredentialDto extends Z.class({
	/** Tells the admin which integration uses the credential. */
	name: z.string().trim().min(1).max(128),
	/** The only type for now. n8n creates the secret; a user cannot choose it. */
	type: z.literal('client_secret').prefault('client_secret'),
	/** An ISO 8601 date-time. Without it, the credential stays valid until a revoke. */
	expiresAt: isoDateTime({ offset: true })
		// The format check does not check the range of the offset, for example `+99:99`.
		.refine((value) => !Number.isNaN(Date.parse(value)), 'Give a valid date-time')
		.optional(),
}) {}
