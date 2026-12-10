<<<<<<< HEAD
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

import { parse } from './parse';
=======
import type { INodeProperties } from 'n8n-workflow';
import { z } from 'zod/v4';

const fieldsSchema = z.record(z.string(), z.custom<Partial<INodeProperties>>());

const entrySchema = z
	.object({
		exclude: z.string().optional(),
		flatten: z.string().optional(),
		fields: fieldsSchema.optional(),
		default: z.literal(true).optional(),
	})
	.strict();
>>>>>>> 7e4b4d51 (refactor(core): Move the shared backend packages to zod/v4 (no-changelog) (#46740))

const overridesSchema = z
	.object({ exclude: z.record(z.string()), flatten: z.record(z.string()).optional() })
	.strict();

const moduleSchema = z.object({ overrides: overridesSchema });

export type Overrides = z.infer<typeof overridesSchema>;

export async function loadOverrides(file: string): Promise<Overrides> {
	const loaded: unknown = await import(pathToFileURL(file).href);
	return parse(moduleSchema, loaded, `the overrides in ${file}`).overrides;
}
