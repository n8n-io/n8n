import { z } from 'zod';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const projectIconSchema = z.object({
	type: z.enum(['emoji', 'icon']),
	value: z.string(),
});

const customTelemetryTagSchema = z.object({
	key: z.string(),
	value: z.string(),
});

export const serializedProjectSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	description: z.string().optional(),
	icon: projectIconSchema.optional(),
	customTelemetryTags: z.array(customTelemetryTagSchema).max(ARRAY_MAX_LENGTH).optional(),
});

export type SerializedProject = z.infer<typeof serializedProjectSchema>;
