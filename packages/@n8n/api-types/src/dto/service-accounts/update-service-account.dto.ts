import { z } from 'zod';

import { Z } from '../../zod-class';
import {
	serviceAccountDescriptionSchema,
	serviceAccountNameSchema,
} from './create-service-account.dto';

/** Changes one or more of the name, the description and the global role. */
export class UpdateServiceAccountDto extends Z.class({
	name: serviceAccountNameSchema.optional(),
	/** An empty description removes the description. */
	description: serviceAccountDescriptionSchema.optional(),
	/** Slug of a global role. The server decides which roles a service account can hold. */
	role: z.string().trim().min(1).optional(),
}) {}
