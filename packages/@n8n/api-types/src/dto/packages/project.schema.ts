import { z } from 'zod';

import { projectIconSchema } from '../../schemas/project.schema';

const customTelemetryTagSchema = z.object({
	key: z.string(),
	value: z.string(),
});

export const serializedProjectSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	description: z.string().optional(),
	// Packages can contain empty icon values. The project API validates them on creation.
	icon: projectIconSchema.extend({ value: z.string() }).optional(),
	customTelemetryTags: z.array(customTelemetryTagSchema).optional(),
});

export type SerializedProject = z.infer<typeof serializedProjectSchema>;
