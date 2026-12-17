import { z } from 'zod';

import { Z } from '../../zod-class';

export const serviceAccountNameSchema = z.string().trim().min(1).max(128);
export const serviceAccountDescriptionSchema = z.string().trim().max(512);

export class CreateServiceAccountDto extends Z.class({
	name: serviceAccountNameSchema,
	/** An empty description is stored as no description. */
	description: serviceAccountDescriptionSchema.optional(),
	/** Slug of a global role. The server decides which roles a service account can hold. */
	role: z.string().trim().min(1),
}) {}
