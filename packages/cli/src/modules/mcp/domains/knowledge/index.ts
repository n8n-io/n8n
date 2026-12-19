import { CreateKnowledgeCollectionDto, UpdateKnowledgeCollectionDto } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { z } from 'zod';

import {
	catalog,
	collection,
	enabled,
	id,
	knowledge,
	modulesActive,
	page,
	pagination,
} from './access';
import { fileActions } from './files';
import { operation, OperationError, type Operation } from '../../operation';

import { userHasScopes } from '@/permissions.ee/check-access';

const transfer = collection.extend({ destinationProjectId: id });

export function knowledgeActions(): Operation[] {
	return [
		operation({
			name: 'get_knowledge_state',
			description:
				'Check whether knowledge collections are enabled and whether agents have a sandbox for search.',
			risk: 'read',
			scope: { editor: 'knowledge:read' },
			enabled: modulesActive,
			input: z.strictObject({ projectId: id }),
			run: async (call, { projectId }) => {
				const { KnowledgeAvailabilityService } = await knowledge(call);
				if (!(await userHasScopes(call.user, ['agent:read'], false, { projectId }))) {
					throw new OperationError('Knowledge collections are unavailable.');
				}
				if (!(await Container.get(KnowledgeAvailabilityService).isCollectionsEnabled())) {
					return { enabled: false };
				}
				const settings = Container.get(ModuleRegistry).settings.get('knowledge');
				return {
					enabled: true,
					sandboxConfigured: settings?.sandboxConfigured === true,
					limits: settings?.limits,
				};
			},
		}),
		operation({
			name: 'list_knowledge_collections',
			description:
				'List visible knowledge collections with project, file totals and agent counts. Optionally filter by project.',
			risk: 'read',
			scope: { editor: 'knowledge:list' },
			enabled,
			input: z.strictObject({ projectId: id.optional(), ...pagination }),
			run: async (call, input) => {
				const service = await catalog(call);
				const { data } = await service.listForUser(call.user);
				return page(
					data.filter(({ homeProject }) => !input.projectId || homeProject.id === input.projectId),
					input,
				);
			},
		}),
		operation({
			name: 'get_knowledge_collection',
			description:
				'Read collection metadata, file totals and agent count. Use list_knowledge_files to find file IDs.',
			risk: 'read',
			scope: { editor: 'knowledge:read' },
			enabled,
			input: collection,
			run: async (call, ref) => {
				const service = await catalog(call);
				return await service.get(call.user, ref);
			},
		}),
		operation({
			name: 'list_knowledge_collection_agents',
			description: 'List the non-archived agents in this project that use the collection.',
			risk: 'read',
			scope: { editor: 'knowledge:read' },
			enabled,
			input: collection.extend(pagination),
			run: async (call, { offset, limit, ...ref }) => {
				const { KnowledgeCollectionCatalogService, KnowledgeCollectionUsageProxy } =
					await knowledge(call);
				const ids = await Container.get(KnowledgeCollectionCatalogService).listAgentIds(
					call.user,
					ref,
				);
				const agents = await Container.get(KnowledgeCollectionUsageProxy).findAgents(ids, call.ctx);
				const visible = agents
					.filter(({ isArchived, projectId }) => !isArchived && projectId === ref.projectId)
					.map(({ id, name, projectId }) => ({ id, name, projectId }))
					.sort((a, b) => a.name.localeCompare(b.name));
				return page(visible, { offset, limit });
			},
		}),
		operation({
			name: 'create_knowledge_collection',
			description:
				'Create an empty collection in a project. The description tells agents when to use it.',
			risk: 'write',
			scope: { editor: 'knowledge:create' },
			enabled,
			input: CreateKnowledgeCollectionDto.schema.extend({ projectId: id }).strict(),
			run: async (call, { projectId, ...payload }) => {
				const service = await catalog(call);
				return await service.create(call.user, projectId, payload);
			},
		}),
		operation({
			name: 'update_knowledge_collection',
			description: 'Change the name or description of a collection. Omit fields to keep them.',
			risk: 'write',
			scope: { editor: 'knowledge:update' },
			enabled,
			input: collection
				.extend(UpdateKnowledgeCollectionDto.schema.shape)
				.refine(({ name, description }) => name !== undefined || description !== undefined),
			run: async (call, { projectId, collectionId, ...payload }) => {
				const service = await catalog(call);
				return await service.update(call.user, projectId, collectionId, payload);
			},
		}),
		operation({
			name: 'preview_knowledge_collection_transfer',
			description:
				'Check for name conflicts and see which agents would lose access after a move. Requires edit access in both projects.',
			risk: 'read',
			scope: { editor: 'knowledge:read' },
			enabled,
			input: transfer,
			run: async (call, { destinationProjectId, ...ref }) => {
				const service = await catalog(call);
				return await service.previewTransfer(call.user, ref, destinationProjectId);
			},
		}),
		operation({
			name: 'transfer_knowledge_collection',
			description:
				'Move a collection and its files to another project. Agents outside the destination lose access. Preview the move first.',
			risk: 'destructive',
			scope: { editor: 'knowledge:update' },
			enabled,
			input: transfer,
			run: async (call, { destinationProjectId, ...ref }) => {
				const service = await catalog(call);
				return await service.transfer(call.user, ref, destinationProjectId);
			},
		}),
		operation({
			name: 'delete_knowledge_collection',
			description: 'Permanently delete a collection and its files and remove it from all agents.',
			risk: 'destructive',
			scope: { editor: 'knowledge:delete' },
			enabled,
			input: collection,
			run: async (call, { projectId, collectionId }) => {
				const service = await catalog(call);
				return await service.delete(call.user, projectId, collectionId);
			},
		}),
		...fileActions(),
	];
}
