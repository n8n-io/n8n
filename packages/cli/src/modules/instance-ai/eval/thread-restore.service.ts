import {
	AgentJsonConfigSchema,
	agentModelSlots,
	findSeedFolderIssues,
	findSeedKnowledgeCollectionIssues,
	findUnbackedSeedWorkflowTools,
	getAgentModelProviderCredentialTypes,
	isValidSourceWorkflowId,
	type AgentJsonConfig,
	type InstanceAiEvalRestoreThreadRequest,
	type InstanceAiEvalSeedAgent,
	type InstanceAiEvalSeedDataTable,
	type InstanceAiEvalSeedFolder,
	type InstanceAiEvalSeedKnowledgeCollection,
	type InstanceAiEvalSeedWorkflow,
} from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import {
	CredentialsRepository,
	SharedWorkflowRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
	type User,
	type WorkflowEntity,
} from '@n8n/db';
import type { PolicedWorkflow, PolicyCleared } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { getProviderPrefix } from '@n8n/ai-utilities/agent-config';
import { seedAgentBuilderTargetMetadata } from '@n8n/instance-ai';
import { isRecord } from '@n8n/utils/is-record';
import {
	jsonParse,
	PROJECT_ROOT,
	type IConnections,
	type INode,
	type INodeCredentials,
} from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { BadRequestError } from '@n8n/errors';
import { AgentDraftService } from '@/modules/agents/agent-draft.service';
import { KnowledgeCollectionCatalogService } from '@/modules/knowledge/collections/knowledge-collection-catalog.service';
import { KnowledgeCollectionFileService } from '@/modules/knowledge/collections/knowledge-collection-file.service';
import { KnowledgeCollectionsSettingsService } from '@/modules/knowledge/collections/knowledge-collections-settings.service';
import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { DataTableService } from '@n8n/backend-module-data-table';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { hasViolations, PolicyViolationError } from '@/policy/policy-violation.error';
import { FolderService } from '@/services/folder.service';
import { validateWorkflowNodeGroups } from '@/workflow-helpers';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { WorkflowService } from '@/workflows/workflow.service';

function isWorkflowNode(value: unknown): value is INode {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === 'string' &&
		typeof value.name === 'string' &&
		typeof value.type === 'string' &&
		typeof value.typeVersion === 'number' &&
		Array.isArray(value.position) &&
		value.position.length === 2 &&
		value.position.every((coordinate) => typeof coordinate === 'number') &&
		isRecord(value.parameters)
	);
}

function isConnections(value: unknown): value is IConnections {
	return isRecord(value);
}

/** Empty every `credential`/`credentialId` string and `credentials` map, at any
 *  depth — they address the instance the seed came from. Emptied rather than
 *  deleted: both are required fields, and empty is the unconfigured state the
 *  config schema already models. */
function blankCredentialValues(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(blankCredentialValues);
	if (!isRecord(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, entry]) => {
			if ((key === 'credential' || key === 'credentialId') && typeof entry === 'string')
				return [key, ''];
			if (key === 'credentials' && isRecord(entry)) return [key, {}];
			return [key, blankCredentialValues(entry)];
		}),
	);
}

/** Without the knowledge module and the agent sandbox, an agent gets no
 *  knowledge tools, and the case would grade it without its documents. */
function assertFileKnowledgeEnabled(): void {
	if (Container.get(KnowledgeAvailabilityService).isFileKnowledgeEnabled()) return;
	throw new BadRequestError(
		'The seed attaches knowledge files, but this instance cannot search them: file knowledge ' +
			'needs the knowledge module and the agent sandbox (N8N_AGENTS_AI_SANDBOX_ENABLED). ' +
			'This is a harness limitation, not an agent failure.',
	);
}

/** Collections need the same sandbox as agent files, and the collections feature
 *  on top: the module, the environment value, the admin switch and Agents. The
 *  restore turns the admin switch on when it is off, because an eval instance has
 *  no admin to do it. An environment-managed switch cannot change, so it fails. */
async function assertCollectionsReady(): Promise<void> {
	const settings = Container.get(KnowledgeCollectionsSettingsService);
	if (!(await settings.isEnabled())) {
		if (settings.isManagedByEnv) {
			throw new BadRequestError(
				'The seed creates knowledge collections, but the environment turns collections off ' +
					'(N8N_KNOWLEDGE_COLLECTIONS_MANAGED_BY_ENV is set and N8N_KNOWLEDGE_COLLECTIONS_ENABLED is false). ' +
					'This is a harness limitation, not an agent failure.',
			);
		}
		await settings.setEnabled(true);
	}

	if (await Container.get(KnowledgeAvailabilityService).isCollectionsEnabled()) {
		return;
	}

	throw new BadRequestError(
		'The seed creates knowledge collections, but this instance has collections off: collections ' +
			'need the knowledge module, N8N_KNOWLEDGE_COLLECTIONS_ENABLED=true and Agents turned on. ' +
			'This is a harness limitation, not an agent failure.',
	);
}

/** The part of a restore request that names the artifacts to recreate. The
 *  messages are read only to build the agent-builder binding. */
export type SeedArtifactsRequest = Pick<
	InstanceAiEvalRestoreThreadRequest,
	| 'messages'
	| 'folders'
	| 'dataTables'
	| 'workflows'
	| 'agents'
	| 'knowledgeCollections'
	| 'uniquifyNames'
>;

export interface RestoredSeedArtifacts {
	/** Created folder ids, positional to the seed `folders`. */
	folderIds: string[];
	dataTableIds: string[];
	/** The seed workflow ids, created or re-applied. */
	workflowIds: string[];
	/** Only the workflows this restore created. A re-applied seed is not here. */
	createdWorkflowIds: string[];
	publishedWorkflowIds: string[];
	agentIds: string[];
	/** The knowledge files stored across the seeded agents. */
	knowledgeFileCount: number;
	/** Created collection ids, positional to the seed `knowledgeCollections`. */
	knowledgeCollectionIds: string[];
	/** Thread metadata that binds the seeded agents as build targets. Undefined
	 *  when the restore created no agents. The caller writes it. */
	agentBuilderBinding: Record<string, unknown> | undefined;
	/** Best-effort undo of everything this restore created. Never throws. */
	rollback: () => Promise<void>;
}

/** Recreates the folders, data tables, workflows and agents a conversation seed
 *  references, so a restored message history's ids resolve. Used by the eval
 *  restore endpoint. */
@Service()
export class EvalThreadRestoreService {
	constructor(
		private readonly workflowRepo: WorkflowRepository,
		private readonly sharedWorkflowRepo: SharedWorkflowRepository,
		private readonly credentialsRepo: CredentialsRepository,
		private readonly workflowPublishedVersionRepo: WorkflowPublishedVersionRepository,
		private readonly dataTableService: DataTableService,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly workflowHistoryService: WorkflowHistoryService,
		private readonly workflowService: WorkflowService,
		private readonly folderService: FolderService,
		private readonly licenseState: LicenseState,
	) {}

	/**
	 * Recreate every artifact a seed names, in dependency order: folders, data
	 * tables, workflows, publish, agents. Then build the agent-builder binding.
	 * The seed is validated before anything is created. If a step fails, this
	 * rolls back its own partial work and rethrows. On success, the caller gets a
	 * `rollback` to undo the restore when a later step of its own fails.
	 *
	 * This does not read or write a thread: the caller resolves the project and
	 * the credential allowlist, and writes the binding and the messages.
	 */
	async restoreSeedArtifacts(
		seed: SeedArtifactsRequest,
		projectId: string,
		user: User,
		allowedCredentialIds?: Set<string>,
	): Promise<RestoredSeedArtifacts> {
		const workflows = seed.workflows ?? [];
		const agents = seed.agents ?? [];
		const folders = seed.folders ?? [];
		const knowledgeCollections = seed.knowledgeCollections ?? [];

		await this.assertSeedIsRestorable(seed);

		// Folders first: the workflows are created inside them. `restoreFolders`
		// rolls its own partial work back, so nothing else exists yet if it fails.
		const folderIdMap = await this.restoreFolders(folders, projectId, user);
		// Positional to `folders`, like `workflowIds` to `workflows`, so the harness
		// can pair each created id with the seed folder it came from.

		const folderIds = folders.flatMap((folder) => {
			const id = folderIdMap.get(folder.id);
			return id === undefined ? [] : [id];
		});

		let dataTableIds: string[] = [];
		let createdWorkflowIds: string[] = [];
		let publishedWorkflowIds: string[] = [];
		let agentIds: string[] = [];
		let createdKnowledgeCollectionIds: string[] = [];

		// Undo everything created so far, so a partial restore doesn't leak
		// folders/tables/workflows/agents into the shared eval project.
		const rollback = async () => {
			await this.deleteKnowledgeCollections(createdKnowledgeCollectionIds, projectId, user);
			await this.deleteAgents(agentIds, projectId, user);
			// Every seed this restore published, not only the created ones: a re-applied
			// seed is not in `createdWorkflowIds`, so the delete below never sees it.
			await this.unpublishWorkflows(publishedWorkflowIds);
			await this.deleteWorkflows(createdWorkflowIds);
			await this.deleteDataTables(dataTableIds, projectId);
			// Last, with the contents moved to the root: a re-applied seed workflow
			// (moved into the folder, not created) is kept by this rollback, so the
			// folder must not take it down.
			await this.deleteFolders(folders, folderIdMap, projectId, user);
		};

		try {
			// Data tables before workflows: the workflows reference them, and their ids
			// are rewritten to the recreated tables' ids during workflow restore.
			const dataTableIdMap = await this.restoreDataTables(seed.dataTables ?? [], projectId, {
				uniquifyNames: seed.uniquifyNames ?? true,
			});

			dataTableIds = [...dataTableIdMap.values()];
			createdWorkflowIds = await this.restoreWorkflows(
				workflows,
				projectId,
				user,
				dataTableIdMap,
				allowedCredentialIds,
				folderIdMap,
			);

			// BEFORE the caller's message write, which the rollback cannot undo: a
			// refused activation (no trigger, webhook conflict, unresolved credential)
			// must fail while the restore is still fully rollback-able.
			publishedWorkflowIds = await this.publishSeedWorkflows(workflows, user);
			agentIds = await this.restoreAgents(
				agents,
				projectId,
				user,
				dataTableIdMap,
				allowedCredentialIds,
			);

			// After every create, so the rollback's agent delete also removes what was stored.
			const knowledgeFileCount = await this.attachKnowledgeFiles(agents, projectId, user);

			// After the agents exist: each collection is linked to its agents.
			createdKnowledgeCollectionIds = await this.restoreKnowledgeCollections(
				knowledgeCollections,
				projectId,
				user,
			);

			// Built (and validated) here, BEFORE the caller writes the messages: a
			// rejected binding (two agents whose refs collide) must fail while the
			// restore is still fully rollback-able.
			const agentBuilderBinding =
				agentIds.length > 0
					? seedAgentBuilderTargetMetadata(
							agents.map((agent) => ({
								agentId: agent.id,
								projectId,
								name: agent.config.name,
								ref: agent.config.name,
							})),
							seed.messages,
						)
					: undefined;

			return {
				folderIds,
				dataTableIds,
				workflowIds: workflows.map((workflow) => workflow.id),
				createdWorkflowIds,
				publishedWorkflowIds,
				agentIds,
				knowledgeFileCount,
				knowledgeCollectionIds: createdKnowledgeCollectionIds,
				agentBuilderBinding,
				rollback,
			};
		} catch (error) {
			await rollback();
			throw error;
		}
	}

	/**
	 * Make sure the seed can be restored before anything is created, so an
	 * invalid seed fails with no rollback.
	 */
	private async assertSeedIsRestorable(seed: SeedArtifactsRequest): Promise<void> {
		const workflows = seed.workflows ?? [];
		const agents = seed.agents ?? [];
		const folders = seed.folders ?? [];
		const knowledgeCollections = seed.knowledgeCollections ?? [];

		// Cross-field, so the schema can't own it: a seeded agent's workflow tool is
		// resolved by DISPLAY NAME, and a name no seeded workflow carries restores a
		// dead tool (or binds an unrelated ambient workflow of the same name).
		const unbacked = findUnbackedSeedWorkflowTools(seed);
		if (unbacked.length > 0) {
			throw new BadRequestError(
				unbacked
					.map(
						({ agentId, target }) =>
							`Seed agent ${agentId} has a workflow tool targeting ${JSON.stringify(target)}, which no seeded workflow's name matches`,
					)
					.join('; '),
			);
		}

		// Also cross-field: a workflow's `parentFolderId` must name a seeded folder.
		const folderIssues = findSeedFolderIssues({ folders, workflows });
		if (folderIssues.length > 0) {
			throw new BadRequestError(folderIssues.join('; '));
		}

		const invalidWorkflowIds = workflows.flatMap(({ id }) =>
			isValidSourceWorkflowId(id) ? [] : [id],
		);

		if (invalidWorkflowIds.length > 0) {
			throw new BadRequestError(`Invalid seed workflow ids: ${invalidWorkflowIds.join(', ')}`);
		}

		// Cross-field, like the folder check: the schema sees one collection at a time.
		const collectionIssues = findSeedKnowledgeCollectionIssues({ agents, knowledgeCollections });
		if (collectionIssues.length > 0) {
			throw new BadRequestError(collectionIssues.join('; '));
		}

		if (
			agents.some((agent) => (agent.knowledgeFiles?.length ?? 0) > 0) ||
			knowledgeCollections.some((collection) => collection.files.length > 0)
		) {
			assertFileKnowledgeEnabled();
		}

		if (knowledgeCollections.length > 0) {
			await assertCollectionsReady();
		}
	}

	/**
	 * Create each seed folder in the project, parents before children, and map
	 * its seed id to the created one (the id is server-generated, like a data
	 * table's). Names are created VERBATIM, with no seed suffix: the live turn
	 * names the folder the way a user would, so the name has to match exactly.
	 * Rolls back the folders already created if a later one fails.
	 *
	 * Folders are licensed (`feat:folders`). An unlicensed instance fails the
	 * restore instead of seeding without the folder, because the case would then
	 * grade the agent against a folder that does not exist.
	 */
	async restoreFolders(
		folders: InstanceAiEvalSeedFolder[],
		projectId: string,
		user: User,
	): Promise<Map<string, string>> {
		const idMap = new Map<string, string>();
		if (folders.length === 0) return idMap;
		if (!this.licenseState.isFoldersLicensed()) {
			throw new BadRequestError(
				'Seeding folders requires the `feat:folders` license feature, which this instance does not have. ' +
					'CI/real instance: needs N8N_LICENSE_ACTIVATION_KEY + N8N_LICENSE_CERT. ' +
					'Local run with E2E_TESTS=true: /rest/e2e/reset stubs the license to ALL-FALSE, so re-enable it after seeding the owner: ' +
					'PATCH /rest/e2e/feature {"feature":"feat:folders","enabled":true}',
			);
		}
		try {
			// Parents first: a child needs its parent's created id. The
			// `findSeedFolderIssues` pass in `restoreSeedArtifacts` guarantees every
			// chain ends at a root.
			const pending = [...folders];
			while (pending.length > 0) {
				const index = pending.findIndex(
					(folder) => folder.parentFolderId === undefined || idMap.has(folder.parentFolderId),
				);
				// Guards the loop against a caller that skipped the reference check,
				// where `splice(-1)` would silently create the last folder at the root.
				if (index === -1) {
					throw new BadRequestError(
						`Seed folders ${pending.map((folder) => `"${folder.id}"`).join(', ')} have no creatable parent`,
					);
				}
				const [folder] = pending.splice(index, 1);
				const created = await this.folderService.createFolder(
					{
						name: folder.name,
						parentFolderId:
							folder.parentFolderId === undefined ? undefined : idMap.get(folder.parentFolderId),
					},
					projectId,
				);
				idMap.set(folder.id, created.id);
			}
		} catch (error) {
			await this.deleteFolders(folders, idMap, projectId, user);
			throw error;
		}
		return idMap;
	}

	/**
	 * Best-effort delete (rollback of a failed restore), through the product's
	 * own folder delete with the contents transferred to the project root.
	 * Nothing inside is archived or cascaded away: a re-applied seed workflow
	 * (one this restore moved into the folder but did not create) survives at
	 * the root, which is where the rollback leaves it in every other respect.
	 *
	 * Children before parents, and a parent whose child could not be deleted is
	 * kept: deleting it would move that child to the root under a name nothing
	 * evicts, while the kept parent still carries the seed name the next run's
	 * eviction matches. Folders the map does not know (never created) are skipped.
	 */
	async deleteFolders(
		folders: InstanceAiEvalSeedFolder[],
		idMap: Map<string, string>,
		projectId: string,
		user: User,
	): Promise<void> {
		const depth = (folder: InstanceAiEvalSeedFolder): number => {
			let level = 0;
			let parentId = folder.parentFolderId;
			while (parentId !== undefined && level < folders.length) {
				level += 1;
				parentId = folders.find((candidate) => candidate.id === parentId)?.parentFolderId;
			}
			return level;
		};
		const failed = new Set<string>();
		for (const folder of [...folders].sort((a, b) => depth(b) - depth(a))) {
			const createdId = idMap.get(folder.id);
			if (createdId === undefined) continue;
			if (folders.some((child) => child.parentFolderId === folder.id && failed.has(child.id))) {
				failed.add(folder.id);
				continue;
			}
			try {
				await this.folderService.deleteFolder(user, createdId, projectId, {
					transferToFolderId: PROJECT_ROOT,
				});
			} catch {
				failed.add(folder.id); // best-effort
			}
		}
	}

	/**
	 * Recreate each seed data table and map its seed id to the freshly created
	 * one. Tables are created under a uniquified name (names are unique per
	 * project; the id, which the workflow references, is what matters). A table
	 * declaring `rows` is seeded with them against its declared column types
	 * (TRUST-311) — free-text `dataSetup` can't declare types, so a string id
	 * like `row_001` would otherwise be rejected by a `number` column. Rolls back
	 * tables already created if a later table (or its rows) fails.
	 *
	 * `uniquifyNames` (default true) appends a unique suffix to each name to dodge
	 * the per-project unique-name constraint — safe when the seed workflow
	 * references tables by id (id-remap). Pass false to keep the EXACT declared
	 * name, so a freshly-built workflow's by-name references resolve (TRUST-311
	 * scenario seeding).
	 */
	async restoreDataTables(
		dataTables: InstanceAiEvalSeedDataTable[],
		projectId: string,
		options: { uniquifyNames?: boolean } = {},
	): Promise<Map<string, string>> {
		const uniquifyNames = options.uniquifyNames ?? true;
		const idMap = new Map<string, string>();
		try {
			for (const table of dataTables) {
				// Short ids would risk corrupting unrelated substrings in the
				// whole-document id remap below; refuse them.
				if (table.id.length < 8) {
					throw new BadRequestError(
						`Seed data table id "${table.id}" is too short to remap safely (need ≥8 chars)`,
					);
				}
				let name = table.name;
				if (uniquifyNames) {
					const suffix = ` [seed ${randomUUID().slice(0, 8)}]`;
					name = `${table.name.slice(0, 128 - suffix.length)}${suffix}`;
				}
				const created = await this.dataTableService.createDataTable(projectId, {
					name,
					columns: table.columns,
				});
				// Map before seeding rows so a row-insert failure rolls this table back too.
				idMap.set(table.id, created.id);
				if (table.rows && table.rows.length > 0) {
					await this.dataTableService.insertRows(created.id, projectId, table.rows);
				}
			}
		} catch (error) {
			await this.deleteDataTables([...idMap.values()], projectId);
			throw error;
		}
		return idMap;
	}

	/**
	 * Reset an existing data table's rows to exactly `rows` (clear-then-insert).
	 * Used for the per-scenario row seeding of a case whose tables were created
	 * empty before the build turn (TRUST-311 follow-up): the table already exists
	 * (the built workflow bound its id), so we only swap the rows a scenario
	 * declares — clearing whatever a prior scenario or a build-time execution
	 * left. Rows are validated against each column's type by `insertRows`.
	 */
	async reseedDataTableRows(
		tableId: string,
		projectId: string,
		rows: NonNullable<InstanceAiEvalSeedDataTable['rows']>,
	): Promise<void> {
		await this.dataTableService.clearRows(tableId, projectId);
		if (rows.length > 0) {
			await this.dataTableService.insertRows(tableId, projectId, rows);
		}
	}

	/** Best-effort delete (rollback of a failed restore). */
	async deleteDataTables(dataTableIds: string[], projectId: string): Promise<void> {
		for (const id of dataTableIds) {
			try {
				await this.dataTableService.deleteDataTable(id, projectId);
			} catch {
				// best-effort
			}
		}
	}

	/** Recreate each seed agent from its config. A seed skill body becomes a new
	 *  skill of that agent only, and the agent ref points to the new id. Deleting
	 *  the agent deletes the skill, so a rollback on failure leaves no skills behind.
	 *  Names are not uniquified as seed data tables' are; see `remapSeedArtifactIds`. */
	async restoreAgents(
		agents: InstanceAiEvalSeedAgent[],
		projectId: string,
		user: User,
		dataTableIdMap: Map<string, string> = new Map(),
		allowedCredentialIds?: Set<string>,
	): Promise<string[]> {
		if (agents.length === 0) return [];
		const agentsService = this.agentDrafts();
		const created: string[] = [];
		try {
			for (const agent of agents) {
				// An agent's node tools carry data-table ids from the instance the seed
				// was authored on — same rewrite the workflow restore does.
				const config = AgentJsonConfigSchema.safeParse(
					blankCredentialValues(this.remapDataTableIds(agent.config, dataTableIdMap)),
				);
				if (!config.success) {
					throw new BadRequestError(
						`Seed agent ${agent.id} config became invalid after blanking its credentials`,
					);
				}
				const schema = await this.bindModelCredentials(
					config.data,
					projectId,
					allowedCredentialIds,
				);
				// `create` refuses a colliding id rather than overwriting, so a seed can
				// never clobber an agent that already exists.
				await agentsService.createDraft(user, projectId, schema.name, {
					id: agent.id,
					schema,
					...(agent.skills ? { skills: agent.skills } : {}),
					...(agent.tools ? { tools: agent.tools } : {}),
				});
				created.push(agent.id);
			}
		} catch (error) {
			await this.deleteAgents(created, projectId, user);
			throw error;
		}
		return created;
	}

	/** Attach each seed agent's documents as its uploaded knowledge files, and
	 *  return how many were stored. The agents must exist: a delete of an agent
	 *  also deletes its files, which is what the rollback relies on. */
	async attachKnowledgeFiles(
		agents: InstanceAiEvalSeedAgent[],
		projectId: string,
		user: User,
	): Promise<number> {
		let stored = 0;
		for (const agent of agents) {
			const files = agent.knowledgeFiles ?? [];
			if (files.length === 0) continue;
			stored += await this.agentDrafts().attachKnowledgeFiles(
				user,
				projectId,
				agent.id,
				files.map(({ name, content }) => ({ fileName: name, content })),
			);
		}
		return stored;
	}

	/**
	 * Create each seed collection in the project, fill it with its documents, and
	 * link it to its agents. The runtime of a linked agent is rebuilt on the link
	 * of a collection, so the agent has the collection tools on its next run.
	 * Deletes the collections already created if a later step fails.
	 * */
	async restoreKnowledgeCollections(
		collections: InstanceAiEvalSeedKnowledgeCollection[],
		projectId: string,
		user: User,
	): Promise<string[]> {
		if (collections.length === 0) {
			return [];
		}

		const collectionCatalogService = Container.get(KnowledgeCollectionCatalogService);
		const collectionFilesService = Container.get(KnowledgeCollectionFileService);
		const createdCollectionIds: string[] = [];

		try {
			for (const collection of collections) {
				// Order matters:
				// 1. create the collection
				// 2. upload the files
				// 3. link the collection to the agents

				// 1. Create the collection
				const { id } = await collectionCatalogService.create(user, projectId, {
					name: collection.name,
					description: collection.description,
				});

				// Before the upload and the links, so a failure in them still deletes this collection.
				createdCollectionIds.push(id);

				// 2. Upload the files to the collection
				if (collection.files.length > 0) {
					await collectionFilesService.uploadTextFiles({
						user,
						projectId,
						collectionId: id,
						files: collection.files.map(({ name, content }) => ({ fileName: name, content })),
					});
				}

				// 3. Link the collection to the agents
				for (const agentId of collection.agentIds) {
					await this.agentDrafts().addKnowledgeCollection(user, projectId, agentId, id);
				}
			}
		} catch (error) {
			await this.deleteKnowledgeCollections(createdCollectionIds, projectId, user);
			throw error;
		}

		return createdCollectionIds;
	}

	/** Best-effort delete (rollback of a failed restore). The delete removes the
	 *  files and the links to the agents with the collection. */
	async deleteKnowledgeCollections(
		collectionIds: string[],
		projectId: string,
		user: User,
	): Promise<void> {
		if (collectionIds.length === 0) {
			return;
		}

		const collectionCatalogService = Container.get(KnowledgeCollectionCatalogService);

		for (const id of collectionIds) {
			try {
				await collectionCatalogService.delete(user, projectId, id);
			} catch {
				// best-effort
			}
		}
	}

	/** Point each model at the thread project's one credential of its provider's
	 *  type (among those the allowlist admits), as `resolveNodeCredentials` does
	 *  for a node. Zero or several candidates keep the blank: the case declared no
	 *  LLM credential, or any pick would be a guess. Covers the main model, the
	 *  sub-agent tiers, and the memory worker models that will run, by the walker
	 *  the eval's own-model resolver uses (`agentModelSlots`). Episodic memory's
	 *  embeddings always run on OpenAI, so its credential (even `managed`) binds
	 *  to `openAiApi`. */
	private async bindModelCredentials(
		config: AgentJsonConfig,
		projectId: string,
		allowedCredentialIds?: Set<string>,
	): Promise<AgentJsonConfig> {
		const bindType = async (types: readonly string[]) =>
			await this.soleAllowedCredential(types, projectId, allowedCredentialIds);
		const bound = structuredClone(config);
		for (const { target } of agentModelSlots(bound)) {
			const id = await bindType(
				getAgentModelProviderCredentialTypes(getProviderPrefix(target.model)),
			);
			if (id) target.credential = id;
		}
		const episodic = bound.memory?.episodicMemory;
		const embeddingId = episodic?.enabled
			? await bindType(getAgentModelProviderCredentialTypes('openai'))
			: undefined;
		if (episodic?.enabled && embeddingId) episodic.credential = embeddingId;
		return bound;
	}

	/** The project's one credential of these types that the allowlist admits. */
	private async soleAllowedCredential(
		types: readonly string[],
		projectId: string,
		allowedCredentialIds?: Set<string>,
	): Promise<string | undefined> {
		if (types.length === 0) return undefined;
		const candidates = (
			await this.credentialsRepo.findByTypesInProject([...types], projectId)
		).filter((c) => allowedCredentialIds?.has(c.id) ?? true);
		return candidates.length === 1 ? candidates[0].id : undefined;
	}

	/** Rewrite the seed's authored data-table ids to the ones the restore just
	 *  created. Whole-document replace: a table id can sit anywhere in a node's
	 *  parameters or an agent tool's config. */
	private remapDataTableIds(value: unknown, dataTableIdMap: Map<string, string>): unknown {
		if (dataTableIdMap.size === 0) return value;
		let serialized = JSON.stringify(value);
		// Longest source id first: if one seeded id prefixes another ("dt1234567" /
		// "dt12345678"), rewriting the short one first would eat the long one's
		// prefix and leave it addressing a table that does not exist.
		const byLongest = [...dataTableIdMap].sort(([a], [b]) => b.length - a.length);
		for (const [oldId, newId] of byLongest) {
			serialized = serialized.replaceAll(oldId, newId);
		}
		return jsonParse<unknown>(serialized);
	}

	/** Best-effort delete (rollback of a failed restore). Resolved per id so a
	 *  rollback can never throw over the failure that triggered it. */
	async deleteAgents(agentIds: string[], projectId: string, user: User): Promise<void> {
		for (const id of agentIds) {
			try {
				await this.agentDrafts().deleteDraft(user, projectId, id);
			} catch {
				// best-effort
			}
		}
	}

	/** Lazy: constructor-injecting this would break every seeded restore — workflows
	 *  and data tables included — on an instance where the agents module is off. */
	private agentDrafts(): AgentDraftService {
		if (!Container.get(ModuleRegistry).isActive('agents')) {
			throw new BadRequestError('Seeding an agent requires the agents module to be enabled');
		}
		return Container.get(AgentDraftService);
	}

	/** Recreate the seed workflows; returns the ids actually created (newly), and
	 *  rolls them back if a later one fails. */
	async restoreWorkflows(
		workflows: InstanceAiEvalSeedWorkflow[],
		projectId: string,
		user: User,
		dataTableIdMap: Map<string, string> = new Map(),
		allowedCredentialIds?: Set<string>,
		folderIdMap: Map<string, string> = new Map(),
	): Promise<string[]> {
		const created: string[] = [];
		try {
			for (const workflow of workflows) {
				const isNew = await this.createWorkflowPinnedToId(
					workflow,
					projectId,
					user,
					dataTableIdMap,
					allowedCredentialIds,
					folderIdMap,
				);
				if (isNew) created.push(workflow.id);
				// Every saved workflow has a history row for its current version, and
				// publishing looks the version up there ("Version not found" without it),
				// so a restored draft gets its row as the product's own save would write.
				await this.workflowHistoryService.snapshotCurrent(workflow.id);
			}
		} catch (error) {
			await this.deleteWorkflows(created);
			throw error;
		}
		return created;
	}

	/** Publish the seeds flagged `published` on the product's own activation path,
	 *  so the workflow is live the way the user's publish left it. Runs before the
	 *  messages: a refusal (unresolved credential, no trigger, webhook conflict)
	 *  must fail while the restore can still be rolled back, and the messages
	 *  cannot be. Every seed attempted is unpublished again on failure. Returns
	 *  the ids it published: the caller's rollback only deletes the workflows this
	 *  restore created, and a re-applied seed is not one of them, so the caller
	 *  unpublishes these when a later step fails. */
	async publishSeedWorkflows(
		workflows: InstanceAiEvalSeedWorkflow[],
		user: User,
	): Promise<string[]> {
		const attempted: string[] = [];
		try {
			for (const workflow of workflows) {
				if (!workflow.published) continue;
				// Activation looks the versionId up in the history ("Version not found"
				// without the row). `restoreWorkflows` already wrote it; this is a no-op
				// then, and keeps publishing a seed safe for any other caller.
				await this.workflowHistoryService.snapshotCurrent(workflow.id);
				// Before the await: activation can throw after its triggers are registered.
				attempted.push(workflow.id);
				await this.workflowService.activateWorkflow(user, workflow.id);
			}
		} catch (error) {
			await this.unpublishWorkflows(attempted);
			throw error;
		}
		return attempted;
	}

	/** Best-effort unpublish (rollback of a failed restore). A re-applied seed that
	 *  was live before the restore ends inactive, on purpose: the restore has already
	 *  overwritten its content, and no trigger should run on a half-restored seed.
	 *  The harness never gets here, it gives every seed a fresh id per run. */
	async unpublishWorkflows(workflowIds: string[]): Promise<void> {
		for (const id of workflowIds) {
			try {
				await this.workflowService.deactivateWorkflowAsSystem(id, 'instance-ai-eval-rollback');
			} catch {
				// best-effort, like deleteWorkflows
			}
		}
	}

	/** Best-effort delete (rollback of a failed restore). A published seed is
	 *  unpublished first, so no trigger stays registered for a row that is gone. */
	async deleteWorkflows(workflowIds: string[]): Promise<void> {
		// One deadline for the whole batch, not one per seed.
		const deadline = Date.now() + 10_000;
		for (const id of workflowIds) {
			try {
				await this.workflowService.deactivateWorkflowAsSystem(id, 'instance-ai-eval-rollback');
			} catch {
				// best-effort
			}
			await this.awaitPublicationTeardown(id, deadline);
			try {
				await this.workflowRepo.delete({ id });
			} catch {
				// best-effort
			}
		}
	}

	/** On the publication service an unpublish only enqueues the teardown: the
	 *  published-version mapping goes once the consumer has torn the triggers
	 *  down, and its RESTRICT FK blocks the delete until then. Wait for it,
	 *  bounded, so a slow consumer costs seconds rather than a leaked seed. Off
	 *  the service no mapping is ever written, so this returns at once. Never
	 *  throws: the delete it guards is attempted either way. */
	private async awaitPublicationTeardown(workflowId: string, deadline: number): Promise<void> {
		try {
			while (await this.workflowPublishedVersionRepo.getPublishedVersionId(workflowId)) {
				if (Date.now() >= deadline) return;
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
		} catch {
			// best-effort
		}
	}

	/**
	 * Insert a workflow at its seeded id (the BeforeInsert hook only generates an
	 * id when unset) and make the project its owner. Node credentials are resolved
	 * against the project's (see `resolveNodeCredentials`). Data-table references
	 * are rewritten to the recreated tables' ids. Returns true if newly created.
	 */
	private async createWorkflowPinnedToId(
		workflow: InstanceAiEvalSeedWorkflow,
		projectId: string,
		user: User,
		dataTableIdMap: Map<string, string>,
		allowedCredentialIds: Set<string> | undefined,
		folderIdMap: Map<string, string>,
	): Promise<boolean> {
		const remapDataTableIds = (value: unknown): unknown =>
			this.remapDataTableIds(value, dataTableIdMap);

		// Resolved before any write, so a stale reference fails the restore
		// instead of landing the workflow at the root of a case that grades
		// folder membership. The seed's placement is authoritative, root included:
		// a re-applied seed without `parentFolderId` moves its stored row to the
		// root, the same way it overwrites the row's nodes.
		const parentFolderId =
			workflow.parentFolderId === undefined ? null : folderIdMap.get(workflow.parentFolderId);
		if (parentFolderId === undefined) {
			throw new BadRequestError(
				`Seed workflow ${workflow.id} is placed in folder "${workflow.parentFolderId}", which this restore did not create`,
			);
		}

		const nodes: INode[] = [];
		for (const [index, node] of workflow.nodes.entries()) {
			if (!isWorkflowNode(node)) {
				throw new BadRequestError(
					`Seed workflow ${workflow.id} node at index ${index} is not a valid workflow node`,
				);
			}
			const { credentials, ...rest } = node;
			const resolved = await this.resolveNodeCredentials(
				workflow,
				credentials,
				projectId,
				allowedCredentialIds,
			);
			const remapped = remapDataTableIds(resolved ? { ...rest, credentials: resolved } : rest);
			if (!isWorkflowNode(remapped)) {
				throw new BadRequestError(
					`Seed workflow ${workflow.id} node at index ${index} became invalid after data-table id remap`,
				);
			}
			nodes.push(remapped);
		}

		const connections = remapDataTableIds(workflow.connections);
		if (!isConnections(connections)) {
			throw new BadRequestError(`Seed workflow ${workflow.id} connections must be an object`);
		}

		const nodeGroups = workflow.nodeGroups ?? [];
		try {
			// Structural checks only, as a source-control import applies: groups were
			// valid on the instance the seed came from.
			validateWorkflowNodeGroups({ nodes, connections, nodeGroups }, null);
		} catch (error) {
			throw new BadRequestError(
				`Seed workflow ${workflow.id} node groups are invalid: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		// Never overwrite a workflow owned by a different project (id collision).
		const owningProject = await this.sharedWorkflowRepo.getWorkflowOwningProject(workflow.id);
		if (owningProject && owningProject.id !== projectId) {
			throw new BadRequestError(
				`Seed workflow id ${workflow.id} already exists in another project; refusing to overwrite`,
			);
		}

		// A seed re-applied to its own project updates that row, so the check must
		// see the stored content and the write must go through the id-bound seal.
		const stored = owningProject ? await this.findStoredWorkflow(workflow.id) : null;

		const entity = this.workflowRepo.create({
			id: workflow.id,
			name: workflow.name,
			nodes,
			connections,
			nodeGroups,
			// oxlint-disable-next-line typescript/no-deprecated -- Initialize the legacy active column for the unpublished seed workflow.
			active: false,
			versionId: randomUUID(),
			parentFolder: parentFolderId === null ? null : { id: parentFolderId },
		});
		const cleared = await this.enforceSeedWorkflowSave(workflow, entity, stored, projectId, user);

		await this.workflowRepo.runInTransaction({ policyCleared: cleared }, async (em, ctx) => {
			if (stored) {
				// oxlint-disable-next-line typescript/no-deprecated
				const { name, nodes, connections, nodeGroups, active, versionId, parentFolder } = entity;
				await this.workflowRepo.updateContent(
					workflow.id,
					// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column when restoring a seed workflow.
					{ name, nodes, connections, nodeGroups, active, versionId, parentFolder },
					ctx,
				);
			} else {
				await this.workflowRepo.createContent(entity, ctx);
				await this.sharedWorkflowRepo.makeOwner([workflow.id], projectId, em);
			}
		});
		return stored === null;
	}

	/** A seed names a node's credential the way the case's fixture does. Keep the
	 *  ref only when the thread's project holds exactly one credential of that type
	 *  and name (among those the thread's credential allowlist admits, when it has
	 *  one), pointed at it, as the product's own resolver does. Anything else
	 *  addresses the source instance and is stripped, so a seed can never reach
	 *  past the eval credential pin. A `published` seed is refused instead: it
	 *  would go live with a node the case meant to be configured, and the case
	 *  could pass for the wrong reason. */
	private async resolveNodeCredentials(
		seed: InstanceAiEvalSeedWorkflow,
		credentials: unknown,
		projectId: string,
		allowedCredentialIds?: Set<string>,
	): Promise<INodeCredentials | undefined> {
		if (!isRecord(credentials)) return undefined;
		const resolved: INodeCredentials = {};
		for (const [type, ref] of Object.entries(credentials)) {
			const name = isRecord(ref) && typeof ref.name === 'string' ? ref.name : undefined;
			if (name === undefined) {
				// Nothing to resolve against: dropped on a draft, refused on a published
				// seed, where activation would not notice the missing credential.
				if (seed.published) {
					throw new BadRequestError(
						`Seed workflow ${seed.id} is published, but its ${type} credential reference has no name`,
					);
				}
				continue;
			}
			const candidates = (
				await this.credentialsRepo.findByNameAndTypeInProject(name, type, projectId)
			).filter((c) => allowedCredentialIds?.has(c.id) ?? true);
			if (candidates.length === 1) {
				resolved[type] = { id: candidates[0].id, name: candidates[0].name };
			} else if (seed.published) {
				throw new BadRequestError(
					`Seed workflow ${seed.id} is published, but its ${type} credential "${name}" matched ${candidates.length} project credentials (need exactly 1)`,
				);
			}
		}
		return Object.keys(resolved).length > 0 ? resolved : undefined;
	}

	private async findStoredWorkflow(id: string): Promise<PolicedWorkflow | null> {
		const [stored] = await this.workflowRepo.findByIds([id], { fields: ['id', 'name', 'nodes'] });
		return stored ? { id: stored.id, name: stored.name, nodes: stored.nodes } : null;
	}

	/**
	 * The caller holds `instanceAi:manage`, but the nodes come from an exported
	 * conversation, so they are policed like any authored save into the thread's
	 * project. A refusal is rethrown naming the seed, so a multi-workflow restore
	 * says which one policy blocked.
	 */
	private async enforceSeedWorkflowSave(
		seed: InstanceAiEvalSeedWorkflow,
		entity: WorkflowEntity,
		stored: PolicedWorkflow | null,
		projectId: string,
		user: User,
	): Promise<PolicyCleared<'workflowSave'>> {
		try {
			return await this.policyEnforcementService.enforceWorkflowSave(
				{
					workflow: { id: stored?.id ?? null, name: entity.name, nodes: entity.nodes },
					storedWorkflow: stored,
					projectId,
				},
				{ kind: 'user', user },
			);
		} catch (error) {
			if (error instanceof PolicyViolationError && hasViolations(error.violations)) {
				throw new PolicyViolationError(
					error.violations,
					`Seed workflow ${seed.id} ("${seed.name}") was refused by policy: ${error.message}`,
				);
			}
			throw error;
		}
	}
}
