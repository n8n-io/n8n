import { z } from 'zod';
import { isoDateTime } from './iso-date-time.schema';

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
	items: z.array(encryptionKeySchema),
});

export type EncryptionKey = z.infer<typeof encryptionKeySchema>;
export type EncryptionKeysList = z.infer<typeof encryptionKeysListSchema>;
