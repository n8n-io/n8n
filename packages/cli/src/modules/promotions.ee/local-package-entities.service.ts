import type { PromotionResource } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { DataTableService } from '@n8n/backend-module-data-table';
import type { User } from '@n8n/db';
import {
	CredentialsRepository,
	SharedCredentialsRepository,
	VariablesRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';

import { DataTableSerializer } from '@/modules/n8n-packages/entities/data-table/data-table.serializer';
import { TagImporter } from '@/modules/n8n-packages/entities/tag/tag-importer';
import { serializeTag } from '@/modules/n8n-packages/entities/tag/tag.exporter';
import { formatEntityFile } from '@/modules/n8n-packages/io/entity-file-format';
import { gitBlobSha } from '@/modules/n8n-packages/io/hashing-package-writer';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { resourceKey, variableResourceKey } from './promotion-preview';

/** `content` is `null` when the user cannot read the table. */
export type LocalDataTable = { content: string | null; blobSha: string };

export type LocalTag = { id: string; name: string; content: string; blobSha: string };

/**
 * Tags, data tables and credentials on this instance that Apply reuses. The local export holds only those that
 * local workflows use, so the others are read here. Each is serialized as the package stores it,
 * so it compares with the branch file.
 */
@Service()
export class LocalPackageEntities {
	constructor(
		private readonly tagImporter: TagImporter,
		private readonly dataTableService: DataTableService,
		private readonly dataTableSerializer: DataTableSerializer,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly variablesRepository: VariablesRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowFinder: WorkflowFinderService,
	) {}

	/**
	 * The credentials, data tables and variables that the projects own. A project deletion
	 * deletes them too, also those that no workflow uses.
	 */
	async ownedByProjects(projectIds: string[]): Promise<PromotionResource[]> {
		if (projectIds.length === 0) return [];
		const [credentials, tables, variables] = await Promise.all([
			// One query for each project, so each credential keeps its project.
			Promise.all(
				projectIds.map(async (projectId) =>
					(await this.sharedCredentialsRepository.findOwnedCredentialsByProjects([projectId])).map(
						({ id, name }) => ({ id, name, projectId }),
					),
				),
			).then((perProject) => perProject.flat()),
			this.moduleRegistry.isActive('data-table')
				? this.dataTableService
						.getManyAndCount({ filter: { projectId: projectIds } })
						.then(({ data }) => data)
				: [],
			this.variablesRepository.findByProjectIds(projectIds),
		]);
		const deleted = (
			type: PromotionResource['type'],
			key: string,
			{ id, name, projectId }: { id: string; name: string; projectId: string },
		): PromotionResource => ({
			key,
			type,
			id,
			name,
			parentKey: resourceKey('project', projectId),
			change: 'deleted',
			selectable: false,
			revision: { before: null, after: null },
		});
		return [
			...credentials.map((credential) =>
				deleted('credential', resourceKey('credential', credential.id), credential),
			),
			...tables.map((table) => deleted('dataTable', resourceKey('dataTable', table.id), table)),
			...variables.map(({ id, key, projectId }) =>
				deleted('variable', variableResourceKey(key, projectId), { id, name: key, projectId }),
			),
		];
	}

	/** The local name of each credential. A credential that Apply only binds keeps this name. */
	async credentialNames(ids: string[]): Promise<Map<string, string>> {
		if (ids.length === 0) return new Map();
		const credentials = await this.credentialsRepository.findNamesByIds(ids);
		return new Map(credentials.map(({ id, name }) => [id, name]));
	}

	/** The local name of each workflow that the user can read. */
	async readableWorkflowNames(user: User, ids: string[]): Promise<Map<string, string>> {
		if (ids.length === 0) return new Map();
		const [workflows, readable] = await Promise.all([
			this.workflowRepository.findByIds(ids, { fields: ['name'] }),
			this.workflowFinder.findWorkflowIdsWithScopeForUser(ids, user, ['workflow:read']),
		]);
		return new Map(
			workflows.flatMap(({ id, name }) => (readable.has(id) ? [[id, name] as const] : [])),
		);
	}

	/** The local tag that Apply uses for each branch tag: the tag with the same ID, else the tag with the same name. */
	async tags(
		branchTags: ReadonlyArray<{ id: string; name: string }>,
	): Promise<Map<string, LocalTag>> {
		if (branchTags.length === 0) return new Map();
		const local = await this.tagImporter.findLocalTags(branchTags);
		return new Map(
			branchTags.flatMap(({ id, name }): Array<[string, LocalTag]> => {
				const tag = local.byId.get(id) ?? local.byName.get(name.trim());
				if (!tag) return [];
				const content = formatEntityFile(serializeTag(tag));
				return [[id, { id: tag.id, name: tag.name, content, blobSha: gitBlobSha(content) }]];
			}),
		);
	}

	/**
	 * With a `projectId`, only the tables that this project owns. A table that the user cannot read
	 * keeps its hash, so that a preview still changes when its schema changes.
	 */
	async dataTables(
		user: User,
		ids: string[],
		projectId: string | null,
	): Promise<Map<string, LocalDataTable>> {
		if (ids.length === 0 || !this.moduleRegistry.isActive('data-table')) return new Map();
		const [tables, readable] = await Promise.all([
			this.dataTableService.findDataTablesByIds(ids),
			this.dataTableService.findDataTablesByIdsForUser(ids, user, ['dataTable:read']),
		]);
		const readableIds = new Set(readable.map(({ id }) => id));
		return new Map(
			tables
				.filter((table) => projectId === null || table.projectId === projectId)
				.map((table) => {
					const content = formatEntityFile(this.dataTableSerializer.serialize(table));
					return [
						table.id,
						{
							content: readableIds.has(table.id) ? content : null,
							blobSha: gitBlobSha(content),
						},
					];
				}),
		);
	}
}
