import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { z } from 'zod';

export const PLAYWRIGHT_DIR = resolve(__dirname, '..', '..', '..', 'playwright');
export const SPEC_DIR = join('tests', 'infrastructure', 'fault-harness');
export const MANIFEST_PATH = join(PLAYWRIGHT_DIR, SPEC_DIR, 'scenarios.json');

export const imageSchema = z
	.string()
	.regex(
		/^[\w./-]+\/n8n:[\w.-]+$/,
		'an n8nio/n8n:<tag> style image, so the runners image can be derived',
	);

export const scenarioSchema = z
	.object({
		issue: z
			.string()
			.regex(/^[A-Z]+-\d+$/)
			.optional(),
		spec: z.string().regex(/\.spec\.ts$/),
		before: imageSchema.nullable(),
		after: imageSchema.nullable(),
		env: z.record(z.string().regex(/^FAULT_HARNESS_[A-Z_]+$/), z.string()).optional(),
	})
	.strict();

export type Scenario = z.infer<typeof scenarioSchema>;

export const manifestSchema = z
	.record(z.string().regex(/^[a-z0-9-]+$/), scenarioSchema)
	.refine((manifest) => Object.keys(manifest).length > 0, 'the manifest lists no scenarios');

export function loadManifest(path = MANIFEST_PATH, specDir = join(PLAYWRIGHT_DIR, SPEC_DIR)) {
	const manifest = manifestSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
	for (const [name, scenario] of Object.entries(manifest)) {
		if (!existsSync(join(specDir, scenario.spec)))
			throw new Error(`${name}: spec ${scenario.spec} not found`);
	}
	return manifest;
}

export const runnersImage = (n8nImage: string) => n8nImage.replace(/\/n8n:/, '/runners:');
