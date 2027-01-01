import { Service } from '@n8n/di';
import type { FolderResourceType } from '@n8n/api-types';
import type { EntityManager, SelectQueryBuilder } from '@n8n/typeorm';
import { DataSource, In, Repository } from '@n8n/typeorm';
import { PROJECT_ROOT } from 'n8n-workflow';

import { Folder, FolderTagMapping, TagEntity } from '../entities';
import type { FolderWithWorkflowAndSubFolderCountAndPath, ListQuery } from '../entities/types-db';
import { chunkIds } from '../utils/chunk-ids';
import { parseListQuerySortBy } from '../utils/list-query-sort';
import { BaseRepository } from './base-repository';
import { TransactionRunner, type OperationContext } from '../services/transaction';

// oxlint-disable-next-line typescript/no-deprecated
type FolderListQueryOptions = ListQuery.Options;

/**
 * Joins a `child` folder to its `parent` row in a recursive folder CTE.
 * The CTE must select `project_id` and `resource_type`, so that a tree stays
 * in one project and one resource type.
 */
export const FOLDER_TREE_JOIN =
	'child.parentFolderId = parent.id AND child.projectId = parent.project_id AND child.resourceType = parent.resource_type';

class FolderTable extends BaseRepository<Folder> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Folder, dataSource.manager, transactionRunner);
	}
}

@Service()
export class FolderRepository extends Repository<Folder> {
	private readonly table: FolderTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Folder, dataSource.manager);

		this.table = new FolderTable(dataSource, transactionRunner);
	}

	async relocateChildrenAndDelete(
		folderId: string,
		projectId: string,
		resourceType: FolderResourceType,
		targetId: string | null,
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);

		await manager.update(
			Folder,
			{ parentFolderId: folderId, homeProject: { id: projectId }, resourceType },
			{ parentFolderId: targetId },
		);
		await manager.delete(Folder, { id: folderId, homeProject: { id: projectId }, resourceType });
	}

	async deleteFolderSubtree(
		folderId: string,
		projectId: string,
		resourceType: FolderResourceType,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(Folder, {
			id: folderId,
			homeProject: { id: projectId },
			resourceType,
		});
	}

	async getAncestorPath(
		folderId: string,
		projectId: string,
		resourceType: FolderResourceType,
	): Promise<Folder[]> {
		const baseQuery = this.createQueryBuilder('folder')
			.select('folder.id', 'id')
			.addSelect('folder.parentFolderId', 'parent_id')
			.where('folder.id = :folderId', { folderId })
			.andWhere('folder.projectId = :projectId', { projectId })
			.andWhere('folder.resourceType = :resourceType', { resourceType });

		const recursiveQuery = this.createQueryBuilder('parent')
			.select('parent.id', 'id')
			.addSelect('parent.parentFolderId', 'parent_id')
			.innerJoin('folder_path', 'child', 'parent.id = child.parent_id')
			.where('parent.projectId = :projectId')
			.andWhere('parent.resourceType = :resourceType');

		const folders = await this.createQueryBuilder('folder')
			.addCommonTableExpression(
				// UNION stops recursion when a cycle repeats an ancestor.
				`${baseQuery.getQuery()} UNION ${recursiveQuery.getQuery()}`,
				'folder_path',
				{ recursive: true },
			)
			.innerJoin('folder_path', 'path', 'folder.id = path.id')
			.setParameters(baseQuery.getParameters())
			.getMany();

		const byId = new Map(folders.map((folder) => [folder.id, folder]));
		const path: Folder[] = [];
		const visited = new Set<string>();
		let current = byId.get(folderId);

		while (current && !visited.has(current.id)) {
			visited.add(current.id);
			path.unshift(current);
			current = current.parentFolderId ? byId.get(current.parentFolderId) : undefined;
		}

		return path;
	}

	async findExistingIds(folderIds: string[]): Promise<Set<string>> {
		const ids = new Set<string>();

		for (const chunk of chunkIds(folderIds)) {
			const found = await this.find({ select: { id: true }, where: { id: In(chunk) } });
			for (const { id } of found) ids.add(id);
		}

		return ids;
	}

	/** On Postgres, a write transaction skips locked folders. Check that all requested IDs are present. */
	async findManyByIds(folderIds: string[], ctx: OperationContext = {}): Promise<Folder[]> {
		const folders = new Map<string, Folder>();
		const manager = this.table.managerFor(ctx);
		const lockFolders =
			ctx.trx && !ctx.trx.isReadOnly() && manager.connection.options.type === 'postgres';

		for (const chunk of chunkIds(folderIds)) {
			// Keep the project of each destination folder stable until the write commits.
			// A folder transfer can lock the same folders in a different order.
			const found = lockFolders
				? await manager
						.createQueryBuilder(Folder, 'folder')
						.leftJoinAndSelect('folder.homeProject', 'homeProject')
						.whereInIds(chunk)
						.setLock('pessimistic_read', undefined, ['folder'])
						.setOnLocked('skip_locked')
						.getMany()
				: await manager.find(Folder, {
						where: { id: In(chunk) },
						relations: { homeProject: true },
					});
			for (const folder of found) folders.set(folder.id, folder);
		}

		return [...folders.values()];
	}

	async getManyAndCount(options: FolderListQueryOptions = {}) {
		const query = this.getManyQuery(options);
		return (await query.getManyAndCount()) as unknown as [
			FolderWithWorkflowAndSubFolderCountAndPath[],
			number,
		];
	}

	async getMany(options: FolderListQueryOptions = {}) {
		const query = this.getManyQuery(options);
		return (await query.getMany()) as unknown as FolderWithWorkflowAndSubFolderCountAndPath[];
	}

	getManyQuery(options: FolderListQueryOptions = {}): SelectQueryBuilder<Folder> {
		const query = this.createQueryBuilder('folder');

		this.applySelections(query, options.select, options.filter);
		this.applyFilters(query, options.filter);
		this.applySorting(query, options.sortBy);
		this.applyPagination(query, options);

		return query;
	}

	private applySelections(
		query: SelectQueryBuilder<Folder>,
		select?: FolderListQueryOptions['select'],
		filter?: FolderListQueryOptions['filter'],
	): void {
		if (select) {
			this.applyCustomSelect(query, select, filter);
		} else {
			this.applyDefaultSelect(query, filter);
		}
	}

	private applyWorkflowCountSelect(
		query: SelectQueryBuilder<Folder>,
		filter?: FolderListQueryOptions['filter'],
	): void {
		if (typeof filter?.isArchived === 'boolean') {
			query.loadRelationCountAndMap('folder.workflowCount', 'folder.workflows', 'workflow', (qb) =>
				qb.andWhere('workflow.isArchived = :isArchived', {
					isArchived: filter.isArchived,
				}),
			);
		} else {
			query.loadRelationCountAndMap('folder.workflowCount', 'folder.workflows');
		}
	}

	private applyDefaultSelect(
		query: SelectQueryBuilder<Folder>,
		filter?: FolderListQueryOptions['filter'],
	): void {
		this.applyWorkflowCountSelect(query, filter);

		query
			.leftJoinAndSelect('folder.homeProject', 'homeProject')
			.leftJoinAndSelect('folder.parentFolder', 'parentFolder')
			.leftJoinAndSelect('folder.tags', 'tags')
			.loadRelationCountAndMap('folder.subFolderCount', 'folder.subFolders')
			.select([
				'folder',
				...this.getProjectFields('homeProject'),
				...this.getTagFields(),
				...this.getParentFolderFields('parentFolder'),
			]);
	}

	private applyCustomSelect(
		query: SelectQueryBuilder<Folder>,
		select?: FolderListQueryOptions['select'],
		filter?: FolderListQueryOptions['filter'],
	): void {
		const selections = ['folder.id'];

		if (select?.resourceType) {
			selections.push('folder.resourceType');
		}

		this.addBasicFields(selections, select);
		this.addRelationFields(query, selections, select, filter);

		query.select(selections);
	}

	private addBasicFields(selections: string[], select?: FolderListQueryOptions['select']): void {
		if (select?.name) selections.push('folder.name');
		if (select?.createdAt) selections.push('folder.createdAt');
		if (select?.updatedAt) selections.push('folder.updatedAt');
	}

	private addRelationFields(
		query: SelectQueryBuilder<Folder>,
		selections: string[],
		select?: FolderListQueryOptions['select'],
		filter?: FolderListQueryOptions['filter'],
	): void {
		if (select?.project) {
			query.leftJoin('folder.homeProject', 'homeProject');
			selections.push(...this.getProjectFields('homeProject'));
		}

		if (select?.tags) {
			query.leftJoin('folder.tags', 'tags').addOrderBy('tags.createdAt', 'ASC');
			selections.push(...this.getTagFields());
		}

		if (select?.parentFolder) {
			query.leftJoin('folder.parentFolder', 'parentFolder');
			selections.push(...this.getParentFolderFields('parentFolder'));
		}

		if (select?.workflowCount) {
			this.applyWorkflowCountSelect(query, filter);
		}

		if (select?.subFolderCount) {
			if (!query.hasRelation(Folder, 'folder.parentFolder')) {
				query.loadRelationCountAndMap('folder.subFolderCount', 'folder.subFolders');
			}
		}
	}

	private getProjectFields(alias: string): string[] {
		return [`${alias}.id`, `${alias}.name`, `${alias}.type`, `${alias}.icon`];
	}

	private getTagFields(): string[] {
		return ['tags.id', 'tags.name'];
	}

	private getParentFolderFields(alias: string): string[] {
		return [`${alias}.id`, `${alias}.name`, `${alias}.parentFolderId`];
	}

	private applyFilters(
		query: SelectQueryBuilder<Folder>,
		filter?: FolderListQueryOptions['filter'],
	): void {
		query.andWhere('folder.resourceType = :resourceType', {
			resourceType: filter?.resourceType ?? 'workflow',
		});

		if (!filter) return;

		this.applyBasicFilters(query, filter);
		this.applyTagsFilter(query, Array.isArray(filter?.tags) ? filter.tags : undefined);

		if (
			filter?.excludeFolderIdAndDescendants &&
			typeof filter.excludeFolderIdAndDescendants === 'string'
		) {
			this.applyExcludeFolderFilter(query, filter.excludeFolderIdAndDescendants);
		}
	}

	private applyBasicFilters(
		query: SelectQueryBuilder<Folder>,
		filter: FolderListQueryOptions['filter'],
	): void {
		if (filter?.folderIds && Array.isArray(filter.folderIds)) {
			query.andWhere('folder.id IN (:...folderIds)', {
				/*
				 * If folderIds is empty, add a dummy value to prevent an error
				 * when using the IN operator with an empty array.
				 */
				folderIds: !filter?.folderIds.length ? [''] : filter?.folderIds,
			});
		}

		if (filter?.projectId) {
			query.andWhere('folder.projectId = :projectId', { projectId: filter.projectId });
		}

		if (filter?.name && typeof filter.name === 'string') {
			query.andWhere('LOWER(folder.name) LIKE LOWER(:name)', {
				name: `%${filter.name}%`,
			});
		}

		if (filter?.parentFolderId === PROJECT_ROOT) {
			query.andWhere('folder.parentFolderId IS NULL');
		} else if (filter?.parentFolderId) {
			query.andWhere('folder.parentFolderId = :parentFolderId', {
				parentFolderId: filter.parentFolderId,
			});
		}
	}

	private applyTagsFilter(query: SelectQueryBuilder<Folder>, tags?: string[]): void {
		if (!Array.isArray(tags) || tags.length === 0) return;

		const subQuery = this.createTagsSubQuery(query, tags);

		query.andWhere(`folder.id IN (${subQuery.getQuery()})`).setParameters({
			tagNames: tags,
			tagCount: tags.length,
		});
	}

	private createTagsSubQuery(
		query: SelectQueryBuilder<Folder>,
		tags: string[],
	): SelectQueryBuilder<FolderTagMapping> {
		return query
			.subQuery()
			.select('ft.folderId')
			.from(FolderTagMapping, 'ft')
			.innerJoin(TagEntity, 'filter_tags', 'filter_tags.id = ft.tagId')
			.where('filter_tags.name IN (:...tagNames)', { tagNames: tags })
			.groupBy('ft.folderId')
			.having('COUNT(DISTINCT filter_tags.name) = :tagCount', {
				tagCount: tags.length,
			});
	}

	private applySorting(query: SelectQueryBuilder<Folder>, sortBy?: string): void {
		if (!sortBy) {
			query.orderBy('folder.updatedAt', 'DESC');
			return;
		}

		const { column, direction } = parseListQuerySortBy(sortBy);
		this.applySortingByField(query, column, direction);
	}

	private applySortingByField(
		query: SelectQueryBuilder<Folder>,
		field: string,
		direction: 'DESC' | 'ASC',
	): void {
		if (field === 'name') {
			query
				.addSelect('LOWER(folder.name)', 'folder_name_lower')
				.orderBy('folder_name_lower', direction);
		} else if (['createdAt', 'updatedAt'].includes(field)) {
			query.orderBy(`folder.${field}`, direction);
		}
	}

	private applyPagination(
		query: SelectQueryBuilder<Folder>,
		options: FolderListQueryOptions,
	): void {
		if (options?.take) {
			query.skip(options.skip ?? 0).take(options.take);
		}
	}

	/** Folders in a project whose name matches exactly, case-insensitively — not a
	 *  `LIKE` scan, so a caller resolving a known name is never crowded out of a
	 *  capped, `updatedAt`-ordered page by unrelated folders sharing a substring.
	 *  Ordered by id: every match shares the same name by construction, so name
	 *  gives no tiebreaker, and leaving order to the query planner would make a
	 *  capped page non-deterministic across calls or database backends. */
	async findManyByExactName(
		projectId: string,
		name: string,
		take: number,
		resourceType: FolderResourceType = 'workflow',
	): Promise<Folder[]> {
		return await this.createQueryBuilder('folder')
			.select(['folder.id', 'folder.name'])
			.where('folder.projectId = :projectId', { projectId })
			.andWhere('folder.resourceType = :resourceType', { resourceType })
			.andWhere('LOWER(folder.name) = LOWER(:name)', { name })
			.orderBy('folder.id', 'ASC')
			.take(take)
			.getMany();
	}

	async findOneOrFailFolderInProject(
		folderId: string,
		projectId: string,
		resourceType: FolderResourceType | undefined,
		em?: EntityManager,
	): Promise<Folder> {
		const manager = em ?? this.manager;
		return await manager.findOneOrFail(Folder, {
			where: {
				id: folderId,
				...(resourceType ? { resourceType } : {}),
				homeProject: {
					id: projectId,
				},
			},
		});
	}

	async transferAllFoldersToProject(
		fromProjectId: string,
		toProjectId: string,
		tx?: EntityManager,
	) {
		const manager = tx ?? this.manager;
		return await manager.update(
			Folder,
			{
				homeProject: { id: fromProjectId },
				resourceType: 'workflow',
			},
			{
				homeProject: { id: toProjectId },
			},
		);
	}

	private applyExcludeFolderFilter(
		query: SelectQueryBuilder<Folder>,
		excludeFolderIdAndDescendants: string,
	): void {
		// Exclude the specific folder by ID
		query.andWhere('folder.id != :excludeFolderIdAndDescendants', {
			excludeFolderIdAndDescendants,
		});

		// Use a WITH RECURSIVE CTE to find all child folders of the excluded folder
		const baseQuery = this.createQueryBuilder('f')
			.select('f.id', 'id')
			.addSelect('f.parentFolderId', 'parentFolderId')
			.addSelect('f.projectId', 'project_id')
			.addSelect('f.resourceType', 'resource_type')
			.where('f.id = :excludeFolderIdAndDescendants', { excludeFolderIdAndDescendants });

		const recursiveQuery = this.createQueryBuilder('child')
			.select('child.id', 'id')
			.addSelect('child.parentFolderId', 'parentFolderId')
			.addSelect('child.projectId', 'project_id')
			.addSelect('child.resourceType', 'resource_type')
			.innerJoin('folder_tree', 'parent', FOLDER_TREE_JOIN);

		const subQuery = this.createQueryBuilder()
			.select('tree.id')
			.addCommonTableExpression(
				`${baseQuery.getQuery()} UNION ALL ${recursiveQuery.getQuery()}`,
				'folder_tree',
				{ recursive: true },
			)
			.from('folder_tree', 'tree')
			.setParameters({ excludeFolderIdAndDescendants });

		// Exclude all children of the specified folder
		query.andWhere(`folder.id NOT IN (${subQuery.getQuery()})`);
	}

	/**
	 * Get all folder and subfolder IDs in a hierarchy (including direct children and all descendants)
	 * @param parentFolderId The ID of the parent folder
	 * @param projectId Optional project ID to restrict search to a project
	 * @returns Array of unique folder IDs including direct children and all descendants
	 */
	async getAllFolderIdsInHierarchy(
		parentFolderId: string,
		projectId?: string,
		resourceType: FolderResourceType = 'workflow',
	): Promise<string[]> {
		// Start with direct children as the base case
		const baseQuery = this.createQueryBuilder('f')
			.select('f.id', 'id')
			.addSelect('f.projectId', 'project_id')
			.addSelect('f.resourceType', 'resource_type')
			.where('f.parentFolderId = :parentFolderId', { parentFolderId });

		baseQuery.andWhere('f.resourceType = :resourceType', { resourceType });

		// Add project filter if provided
		if (projectId) {
			baseQuery.andWhere('f.projectId = :projectId', { projectId });
		}

		// Create the recursive query for descendants
		const recursiveQuery = this.createQueryBuilder('child')
			.select('child.id', 'id')
			.addSelect('child.projectId', 'project_id')
			.addSelect('child.resourceType', 'resource_type')
			.innerJoin('folder_tree', 'parent', FOLDER_TREE_JOIN);

		recursiveQuery.andWhere('child.resourceType = :resourceType', { resourceType });

		// Add project filter if provided
		if (projectId) {
			recursiveQuery.andWhere('child.projectId = :projectId', { projectId });
		}

		// Create the main query with CTE
		const query = this.createQueryBuilder()
			.addCommonTableExpression(
				`${baseQuery.getQuery()} UNION ALL ${recursiveQuery.getQuery()}`,
				'folder_tree',
				{ recursive: true },
			)
			.select('DISTINCT tree.id', 'id')
			.from('folder_tree', 'tree')
			.setParameters(baseQuery.getParameters());

		// Execute the query and extract IDs
		const result = await query.getRawMany<{ id: string }>();
		return result.map((row) => row.id);
	}

	/**
	 * Batched form of {@link getAllFolderIdsInHierarchy}: resolves the descendants
	 * of several parent folders in a single recursive query rather than one query
	 * per parent. Returns descendant ids only (the parents themselves are not
	 * included), deduplicated across all subtrees.
	 */
	async getAllFolderIdsInSubtrees(parentFolderIds: string[]): Promise<string[]> {
		if (parentFolderIds.length === 0) return [];

		// Subtrees are independent, so each chunk resolves in its own recursive
		// query and the ids are merged — a folder reachable from two chunks lands once.
		const ids = new Set<string>();

		for (const chunk of chunkIds(parentFolderIds)) {
			// Base case: the direct children of any requested parent.
			const baseQuery = this.createQueryBuilder('f')
				.select(['f.id AS id', 'f.projectId AS project_id', 'f.resourceType AS resource_type'])
				.innerJoin(
					Folder,
					'anchor',
					'f.parentFolderId = anchor.id AND f.projectId = anchor.projectId AND f.resourceType = anchor.resourceType',
				)
				.where('f.parentFolderId IN (:...parentFolderIds)', { parentFolderIds: chunk });

			// Recursive case: descendants of folders already in the tree.
			const recursiveQuery = this.createQueryBuilder('child')
				.select([
					'child.id AS id',
					'child.projectId AS project_id',
					'child.resourceType AS resource_type',
				])
				.innerJoin('folder_tree', 'parent', FOLDER_TREE_JOIN);

			const query = this.createQueryBuilder()
				.addCommonTableExpression(
					`${baseQuery.getQuery()} UNION ALL ${recursiveQuery.getQuery()}`,
					'folder_tree',
					{ recursive: true },
				)
				.select('DISTINCT tree.id', 'id')
				.from('folder_tree', 'tree')
				.setParameters(baseQuery.getParameters());

			for (const row of await query.getRawMany<{ id: string }>()) ids.add(row.id);
		}

		return [...ids];
	}

	async getFolderPathsToRoot(folderIds: string[]): Promise<Map<string, string[]>> {
		if (!folderIds.length) {
			return new Map();
		}

		// Base query: select all root folders
		const baseQuery = this.createQueryBuilder('folder')
			.select([
				'folder.id as id',
				'folder.name as name',
				'folder.parentFolderId as parentFolderId',
				'folder.projectId as project_id',
				'folder.resourceType as resource_type',
				'CONCAT(folder.name) as path',
				'1 as level',
			])
			.where('folder.parentFolderId IS NULL');

		const recursiveQuery = this.createQueryBuilder('child')
			.select([
				'child.id as id',
				'child.name as name',
				'child.parentFolderId as parentFolderId',
				'child.projectId as project_id',
				'child.resourceType as resource_type',
				"CONCAT(parent.path, '/', child.name) as path",
				'parent.level + 1 as level',
			])
			.innerJoin('folder_paths', 'parent', FOLDER_TREE_JOIN);

		const mainQuery = this.createQueryBuilder()
			.addCommonTableExpression(
				`${baseQuery.getQuery()} UNION ALL ${recursiveQuery.getQuery()}`,
				'folder_paths',
				{ recursive: true },
			)
			.select('fp.id as folder_id, fp.path as folder_path')
			.from('folder_paths', 'fp')
			.where('fp.id IN (:...folderIds)', { folderIds });

		const results = await mainQuery.getRawMany<{
			folder_id: string;
			folder_path: string;
		}>();

		const pathMap = new Map<string, string[]>();

		for (const row of results) {
			const pathNames = row.folder_path.split('/');
			pathMap.set(row.folder_id, pathNames);
		}

		return pathMap;
	}
}
