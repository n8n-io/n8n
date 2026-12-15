import { z } from 'zod';
import { isoDateTime } from './iso-date-time.schema';
import { ARRAY_MAX_LENGTH } from './array-limits';

export const encryptionKeySchema = z.object({
	id: z.string(),
	type: z.string(),
	algorithm: z.string().nullable(),
	status: z.string(),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});

export const encryptionKeysListSchema = z.object({
	count: z.number(),
	items: z.array(encryptionKeySchema).max(ARRAY_MAX_LENGTH),
});

export type EncryptionKey = z.infer<typeof encryptionKeySchema>;
export type EncryptionKeysList = z.infer<typeof encryptionKeysListSchema>;
