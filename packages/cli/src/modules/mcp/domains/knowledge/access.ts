import { ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { type Call, OperationError } from '../../operation';

export const id = z
	.string()
	.min(1)
	.max(64)
	.regex(/^[a-zA-Z0-9_-]+$/);
export const collection = z.strictObject({ projectId: id, collectionId: id });
export const pagination = {
	offset: z.int().nonnegative().default(0),
	limit: z.int().min(1).max(100).default(20),
};

export function page<T>(items: T[], { offset, limit }: { offset: number; limit: number }) {
	const end = offset + limit;
	return {
		data: items.slice(offset, end),
		count: items.length,
		nextOffset: end < items.length ? end : undefined,
	};
}

export function modulesActive() {
	const registry = Container.get(ModuleRegistry);
	return registry.isActive('knowledge') && registry.isActive('agents');
}

// Discovery is synchronous. The services check the live settings, license defaults,
// rollout and project permissions on every request.
export function enabled() {
	const { settings } = Container.get(ModuleRegistry);
	return (
		modulesActive() &&
		settings.get('knowledge')?.collectionsSwitchEnabled !== false &&
		settings.get('agents')?.enabled !== false
	);
}

export async function knowledge({ signal }: Call) {
	signal.throwIfAborted();
	if (!modulesActive()) throw new OperationError('Knowledge collections are unavailable.');
	return await import('@/modules/knowledge/index.js');
}

export async function catalog(call: Call) {
	const { KnowledgeCollectionCatalogService } = await knowledge(call);
	return Container.get(KnowledgeCollectionCatalogService);
}
