import { pathToFileURL } from 'node:url';
import { z } from 'zod/v4';

import { parse } from './parse';

const overridesSchema = z.strictObject({
	exclude: z.record(z.string(), z.string()),
	flatten: z.record(z.string(), z.string()).optional(),
});

const moduleSchema = z.object({ overrides: overridesSchema });

export type Overrides = z.infer<typeof overridesSchema>;

export async function loadOverrides(file: string): Promise<Overrides> {
	const loaded: unknown = await import(pathToFileURL(file).href);
	return parse(moduleSchema, loaded, `the overrides in ${file}`).overrides;
}
