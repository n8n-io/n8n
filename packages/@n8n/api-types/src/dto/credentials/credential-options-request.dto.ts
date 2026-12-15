import type { ICredentialDataDecryptedObject } from 'n8n-workflow';
import { z } from 'zod';

import { jsonValueSchema } from '../../schemas/json-value.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const jsonObjectSchema = z.object({}).catchall(jsonValueSchema);
const credentialDataSchema: z.ZodType<ICredentialDataDecryptedObject> = z.record(
	z.string(),
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.array(z.string()).max(ARRAY_MAX_LENGTH),
		jsonObjectSchema,
		z.array(jsonObjectSchema).max(ARRAY_MAX_LENGTH),
	]),
);

export class CredentialOptionsRequestDto extends Z.class({
	type: z.string().min(1),
	data: credentialDataSchema,
	propertyName: z.string().min(1),
	filter: z.string().optional(),
	paginationToken: z.string().optional(),
}) {}
