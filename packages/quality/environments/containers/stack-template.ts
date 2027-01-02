import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getContainerRuntimeClient, ImageName } from 'testcontainers';

import type { StackConfig } from './services/types';
import { TEST_CONTAINER_IMAGES } from './test-containers';

export const templateRoot =
	process.env.N8N_STACK_TEMPLATE_DIR ?? join(__dirname, 'node_modules/.cache/stack-templates');

// A local tag can change between builds. Never infer the schema from the tag.
export async function templateDirectory() {
	const { image } = await getContainerRuntimeClient();
	const { Id } = await image.inspect(ImageName.fromString(TEST_CONTAINER_IMAGES.n8n));
	return join(templateRoot, Id.replace('sha256:', ''));
}

export function canUseStackTemplate(config: StackConfig) {
	const overrides = [...Object.keys(config.env ?? {}), ...(config.unsetEnv ?? [])];
	return !(
		config.external ||
		config.mains === 0 ||
		config.image ||
		config.userHomeHostDir ||
		config.user ||
		config.n8nContainer ||
		config.files?.length ||
		config.coverageHostDir ||
		config.postgresTls ||
		overrides.some(
			(key) =>
				key.startsWith('DB_') || key.startsWith('N8N_USER_FOLDER') || key === 'N8N_CONFIG_FILES',
		)
	);
}

export async function findStackTemplate(config: StackConfig, database: 'postgres' | 'sqlite') {
	if (
		process.env.N8N_TEST_DISABLE_TEMPLATE_DB === '1' ||
		!canUseStackTemplate(config) ||
		TEST_CONTAINER_IMAGES.n8n !== 'n8nio/n8n:local' ||
		(database === 'postgres' && process.env.TEST_IMAGE_POSTGRES) ||
		!existsSync(templateRoot)
	) {
		return;
	}
	// If the image is absent, let the normal pull policy handle it.
	const dir = await templateDirectory().catch(() => undefined);
	if (!dir) return;
	const path = join(dir, database === 'postgres' ? 'postgres.sql' : 'sqlite.tar');
	return existsSync(path) ? path : undefined;
}
