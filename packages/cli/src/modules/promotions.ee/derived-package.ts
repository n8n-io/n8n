import { getN8nVersion, ModuleRegistry } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { BadRequestError, UserError } from '@n8n/errors';
import { deepFreeze } from '@n8n/utils/object/deep-freeze';
import { LRUCache } from 'lru-cache';
import { InstanceSettings } from 'n8n-core';
import path from 'node:path';
import { ZodError } from 'zod';

import { CredentialRequirementsExtractor } from '@/modules/n8n-packages/entities/credential/credential-requirements.extractor';
import { DataTableRequirementsExtractor } from '@/modules/n8n-packages/entities/data-table/data-table-requirements.extractor';
import { groupRequirementUsage } from '@/modules/n8n-packages/entities/requirement-source';
import { TagRequirementsExtractor } from '@/modules/n8n-packages/entities/tag/tag-requirements.extractor';
import { VariableRequirementsExtractor } from '@/modules/n8n-packages/entities/variable/variable-requirements.extractor';
import { collectNodeTypeUsage } from '@/modules/n8n-packages/entities/workflow/node-type-usage';
import { extractWorkflowRequirements } from '@/modules/n8n-packages/entities/workflow/references/extract-workflow-requirements';
import {
	PackageDirectoryInventoryReader,
	type PackageDirectoryInventory,
	type PackageFileSource,
} from '@/modules/n8n-packages/io/directory/package-directory-inventory-reader';
import { entityIdOfSegment } from '@/modules/n8n-packages/io/manifest-entry';
import { FORMAT_VERSION, readWorkflowMetadataFile } from '@/modules/n8n-packages';
import {
	packageManifestSchema,
	type ManifestEntry,
	type PackageManifest,
	type WorkflowManifestEntry,
} from '@/modules/n8n-packages/spec/manifest.schema';
import { compactRequirements } from '@/modules/n8n-packages/spec/compact-requirements';
import { mergeRequirementConsumers } from '@/modules/n8n-packages/spec/requirement-consumers';
import {
	packageCredentialRequirementSchema,
	type PackageCredentialRequirement,
	type PackageCustomFieldRequirement,
	type PackageDataTableRequirement,
	type PackageNodeTypeRequirement,
	type PackageRequirementConsumer,
	type PackageRequirements,
	type PackageTagRequirement,
	type PackageVariableRequirement,
	type PackageWorkflowRequirement,
} from '@/modules/n8n-packages/spec/requirements.schema';

import { NO_APPLY_PACKAGE_MESSAGE, PACKAGE_SUBFOLDER } from './constants';
import { commitFileSource, GitCommitPackageReader } from './git-commit-package-reader';

export interface DerivedPackageHeader {
	packageFormatVersion: typeof FORMAT_VERSION;
	sourceN8nVersion: string;
	sourceId: string;
}

/** The same extractors the exporter uses, so both sides read workflows alike. */
export interface RequirementExtractors {
	credential: CredentialRequirementsExtractor;
	dataTable: DataTableRequirementsExtractor;
	variable: VariableRequirementsExtractor;
	tag: TagRequirementsExtractor;
}

function compareStrings(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function omitEmpty<T>(items: T[]): T[] | undefined {
	return items.length > 0 ? items : undefined;
}

function entryTarget(filePath: string): string {
	return path.posix.dirname(filePath);
}

function variableIdOf(filePath: string): string {
	return entityIdOfSegment(path.posix.basename(entryTarget(filePath)));
}

/** The inventory checks names per scope only. A Git merge can leave one id in two directories. */
function assertUniqueVariableIds(inventory: PackageDirectoryInventory): void {
	const pathById = new Map<string, string>();
	for (const { path: filePath } of inventory.variables) {
		const id = variableIdOf(filePath);
		const other = pathById.get(id);
		if (other !== undefined) {
			throw new UserError(
				`Package variable files at ${other} and ${filePath} have the same id "${id}".`,
			);
		}
		pathById.set(id, filePath);
	}
}

function sortEntries<T extends { target: string; id: string }>(entries: T[]): T[] {
	return [...entries].sort(
		(a, b) => compareStrings(a.target, b.target) || compareStrings(a.id, b.id),
	);
}

function sortRows<T extends { usedBy: PackageRequirementConsumer[] }>(
	rows: T[],
	keyOf: (row: NoInfer<T>) => string,
): T[] {
	return [...rows]
		.map((row) => ({ ...row, usedBy: mergeRequirementConsumers(row.usedBy) }))
		.sort((a, b) => compareStrings(keyOf(a), keyOf(b)));
}

/** Sorts only the lists that are present, so the output keeps the input's keys. */
export function canonicalizeManifest(manifest: PackageManifest): PackageManifest {
	const { requirements: req } = manifest;
	const byId = ({ id }: { id: string }) => id;
	const lists: Pick<
		PackageManifest,
		| 'preferences'
		| 'projects'
		| 'folders'
		| 'workflows'
		| 'agents'
		| 'skills'
		| 'credentials'
		| 'dataTables'
		| 'variables'
		| 'tags'
		| 'requirements'
	> = {
		...(manifest.preferences ? { preferences: sortEntries(manifest.preferences) } : {}),
		...(manifest.projects ? { projects: sortEntries(manifest.projects) } : {}),
		...(manifest.folders ? { folders: sortEntries(manifest.folders) } : {}),
		...(manifest.workflows ? { workflows: sortEntries(manifest.workflows) } : {}),
		...(manifest.agents ? { agents: sortEntries(manifest.agents) } : {}),
		...(manifest.skills ? { skills: sortEntries(manifest.skills) } : {}),
		...(manifest.credentials ? { credentials: sortEntries(manifest.credentials) } : {}),
		...(manifest.dataTables ? { dataTables: sortEntries(manifest.dataTables) } : {}),
		...(manifest.variables ? { variables: sortEntries(manifest.variables) } : {}),
		...(manifest.tags ? { tags: sortEntries(manifest.tags) } : {}),
		...(req
			? {
					requirements: {
						...req,
						...(req.credentials ? { credentials: sortRows(req.credentials, byId) } : {}),
						...(req.dataTables ? { dataTables: sortRows(req.dataTables, byId) } : {}),
						...(req.workflows ? { workflows: sortRows(req.workflows, byId) } : {}),
						...(req.agents ? { agents: sortRows(req.agents, byId) } : {}),
						...(req.tags ? { tags: sortRows(req.tags, byId) } : {}),
						...(req.customFields
							? { customFields: sortRows(req.customFields, ({ key }) => key) }
							: {}),
						...(req.variables ? { variables: sortRows(req.variables, ({ name }) => name) } : {}),
						...(req.nodeTypes
							? {
									nodeTypes: sortRows(
										req.nodeTypes,
										({ type, typeVersion }) => `${type}@${typeVersion}`,
									),
								}
							: {}),
					},
				}
			: {}),
	};
	return { ...manifest, ...lists };
}

function nestedTooDeeply(filePath: string, cause: RangeError): UserError {
	return new UserError(`Package file at ${filePath} is nested too deeply to read.`, {
		cause,
	});
}

/**
 * Runs an extractor on each workflow. Extractors walk node parameters recursively, so a very
 * deep workflow overflows the stack. Name the file instead of a bare `RangeError`.
 */
function extractFromWorkflows<T>(
	workflows: PackageDirectoryInventory['workflows'],
	extract: (workflow: PackageDirectoryInventory['workflows'][number]) => T[],
): T[] {
	return workflows.flatMap((workflow) => {
		try {
			return extract(workflow);
		} catch (cause) {
			if (!(cause instanceof RangeError)) throw cause;
			throw nestedTooDeeply(workflow.path, cause);
		}
	});
}

/**
 * The workflow schema is looser than the requirement row, for example a node credential with an
 * empty type key. Name the workflow files that use the credential, so the user knows what to fix.
 */
function assertValidCredentialRequirement(
	row: PackageCredentialRequirement,
	workflowsById: ReadonlyMap<string, { path: string }>,
): void {
	const result = packageCredentialRequirementSchema.safeParse(row);
	if (result.success) return;
	const paths = row.usedBy.flatMap(({ id }) => workflowsById.get(id)?.path ?? []);
	const files =
		paths.length === 1
			? `workflow file at ${paths[0]} has`
			: `workflow files at ${paths.join(', ')} have`;
	const issues = result.error.issues.map(({ message }) => message).join('; ');
	throw new UserError(
		`Package ${files} an invalid reference to credential "${row.id}": ${issues}`,
		{ cause: result.error },
	);
}

function deriveRequirements(
	inventory: PackageDirectoryInventory,
	extractors: RequirementExtractors,
): PackageRequirements | undefined {
	const credentialsById = new Map(
		inventory.credentials.map(({ credential }) => [credential.id, credential]),
	);
	const dataTablesById = new Map(
		inventory.dataTables.map(({ dataTable }) => [dataTable.id, dataTable]),
	);
	const workflowsById = new Map(inventory.workflows.map((workflow) => [workflow.id, workflow]));
	const tagsById = new Map(inventory.tags.map(({ tag }) => [tag.id, tag]));

	const credentialExtracted = extractFromWorkflows(inventory.workflows, (workflow) =>
		extractors.credential.extractFromWorkflow({
			id: workflow.id,
			nodes: workflow.content.nodes,
		}),
	);
	// The first reference wins, as in the exporter's fallback.
	const credentialTypeById = new Map<string, string>();
	// The first name wins, as the type. An older branch has no name here, so the row shows the id.
	const credentialNameById = new Map<string, string>();
	for (const { credentialId, credentialType, credentialName } of credentialExtracted) {
		if (!credentialTypeById.has(credentialId)) credentialTypeById.set(credentialId, credentialType);
		if (credentialName && !credentialNameById.has(credentialId)) {
			credentialNameById.set(credentialId, credentialName);
		}
	}
	const credentials: PackageCredentialRequirement[] = [
		...groupRequirementUsage(credentialExtracted, ({ credentialId }) => credentialId),
	].map(([id, { usedBy }]) => {
		const file = credentialsById.get(id);
		const row = {
			id,
			name: file?.name ?? credentialNameById.get(id) ?? id,
			type: file?.type ?? credentialTypeById.get(id),
			usedBy,
		};
		assertValidCredentialRequirement(row, workflowsById);
		return row;
	});

	const dataTableExtracted = extractFromWorkflows(inventory.workflows, (workflow) =>
		extractors.dataTable.extract({ id: workflow.id, nodes: workflow.content.nodes }),
	);
	const dataTables: PackageDataTableRequirement[] = [
		...groupRequirementUsage(dataTableExtracted, ({ dataTableId }) => dataTableId),
	].map(([id, { usedBy }]) => ({
		id,
		name: dataTablesById.get(id)?.name ?? id,
		usedBy,
	}));

	const variableExtracted = extractFromWorkflows(inventory.workflows, (workflow) =>
		extractors.variable.extract({
			id: workflow.id,
			nodes: workflow.content.nodes,
			settings: workflow.content.settings,
		}),
	);
	const variables: PackageVariableRequirement[] = [
		...groupRequirementUsage(variableExtracted, ({ variableName }) => variableName),
	].map(([name, { usedBy }]) => ({ name, usedBy }));

	const workflowExtracted = extractFromWorkflows(inventory.workflows, (workflow) =>
		extractWorkflowRequirements({
			id: workflow.id,
			nodes: workflow.content.nodes,
			settings: workflow.content.settings,
		}),
	);
	const workflows: PackageWorkflowRequirement[] = [
		...groupRequirementUsage(workflowExtracted, ({ referencedWorkflowId }) => referencedWorkflowId),
	].map(([id, { usedBy }]) => {
		const name = workflowsById.get(id)?.name;
		return {
			id,
			...(name !== undefined ? { name } : {}),
			usedBy,
		};
	});

	const tagRowsById = new Map<string, PackageTagRequirement>();
	for (const workflow of inventory.workflows) {
		const usages = extractors.tag.extract({
			id: workflow.id,
			tags: workflow.tagIds.map((id) => ({ id, name: tagsById.get(id)?.name ?? id })),
		});
		for (const { workflowId, tag } of usages) {
			const row = tagRowsById.get(tag.id) ?? { ...tag, usedBy: [] };
			row.usedBy.push({ kind: 'workflow', id: workflowId });
			tagRowsById.set(tag.id, row);
		}
	}
	const tags = [...tagRowsById.values()];

	const customFields = deriveCustomFieldRequirements(inventory);

	const nodeTypes: PackageNodeTypeRequirement[] = collectNodeTypeUsage(
		inventory.workflows.map((workflow) => ({
			workflowId: workflow.id,
			nodes: workflow.content.nodes,
		})),
	);

	return compactRequirements({
		credentials,
		dataTables,
		variables,
		workflows,
		tags,
		customFields,
		nodeTypes,
	});
}

/**
 * One row for each key that a workflow has and `custom-fields.json` defines. The file gives the
 * preset options. The option labels of the values that the file does not hold are added.
 */
function deriveCustomFieldRequirements(
	inventory: PackageDirectoryInventory,
): PackageCustomFieldRequirement[] {
	const definitions = new Map(
		inventory.customFields.map(({ definition }) => [definition.key, definition]),
	);
	const rows = new Map<string, PackageCustomFieldRequirement>();
	for (const workflow of inventory.workflows) {
		for (const [key, values] of Object.entries(workflow.customFields ?? {})) {
			const definition = definitions.get(key);
			if (!definition) continue;
			const row = rows.get(key) ?? { ...definition, options: [...definition.options], usedBy: [] };
			for (const label of definition.type === 'user' ? [] : values) {
				if (!row.options.includes(label)) row.options.push(label);
			}
			row.usedBy.push({ kind: 'workflow', id: workflow.id });
			rows.set(key, row);
		}
	}
	return [...rows.values()];
}

export function derivePackage(
	inventory: PackageDirectoryInventory,
	header: DerivedPackageHeader,
	extractors: RequirementExtractors,
): PackageManifest {
	assertUniqueVariableIds(inventory);

	const projects: ManifestEntry[] | undefined = omitEmpty(
		inventory.projects.map((project) => ({
			id: project.id,
			name: project.name,
			target: project.path,
		})),
	);
	const folders: ManifestEntry[] | undefined = omitEmpty(
		inventory.folders.map((folder) => ({
			id: folder.folder.id,
			name: folder.folder.name,
			target: entryTarget(folder.path),
		})),
	);
	const workflows: WorkflowManifestEntry[] | undefined = omitEmpty(
		inventory.workflows.map((workflow) => ({
			id: workflow.id,
			name: workflow.name,
			target: entryTarget(workflow.path),
			isArchived: workflow.content.isArchived,
		})),
	);
	const credentials: ManifestEntry[] | undefined = omitEmpty(
		inventory.credentials.map(({ path: filePath, credential }) => ({
			id: credential.id,
			name: credential.name,
			target: entryTarget(filePath),
		})),
	);
	const dataTables: ManifestEntry[] | undefined = omitEmpty(
		inventory.dataTables.map(({ path: filePath, dataTable }) => ({
			id: dataTable.id,
			name: dataTable.name,
			target: entryTarget(filePath),
		})),
	);
	const variables: ManifestEntry[] | undefined = omitEmpty(
		inventory.variables.map((file) => {
			const target = entryTarget(file.path);
			return {
				// SerializedVariable has no id; the exporter writes the DB id into the directory.
				id: variableIdOf(file.path),
				name: file.variable.name,
				target,
			};
		}),
	);
	const tags: ManifestEntry[] | undefined = omitEmpty(
		inventory.tags.map(({ path: filePath, tag }) => ({
			id: tag.id,
			name: tag.name,
			target: entryTarget(filePath),
		})),
	);

	const requirements = deriveRequirements(inventory, extractors);
	const manifest = {
		packageFormatVersion: header.packageFormatVersion,
		sourceN8nVersion: header.sourceN8nVersion,
		sourceId: header.sourceId,
		...(projects ? { projects } : {}),
		...(folders ? { folders } : {}),
		...(workflows ? { workflows } : {}),
		...(credentials ? { credentials } : {}),
		...(dataTables ? { dataTables } : {}),
		...(variables ? { variables } : {}),
		...(tags ? { tags } : {}),
		...(requirements ? { requirements } : {}),
	};

	return packageManifestSchema.parse(canonicalizeManifest(manifest));
}

/**
 * The cache key of the package at a commit. A commit never changes, so the entry never goes
 * stale. The key names the scope, so a project slice never serves a read of the whole package.
 */
function commitPackageCacheKey(commitSha: string, projectId?: string): string {
	const key = `${commitSha}:${PACKAGE_SUBFOLDER}`;
	return projectId === undefined ? key : `${key}:${projectId}`;
}

/** The files of a package at one commit, keyed by their path in the package. */
export type CommitPackageFiles = Readonly<{
	commitSha: string;
	files: ReadonlyMap<string, Buffer>;
	/** The project of a slice. Omitted, the files are the whole package. */
	projectId?: string;
}>;

/** A derived package that the reader can share between calls. Callers must not change it. */
export type DerivedPackage = Readonly<{
	inventory: PackageDirectoryInventory;
	manifest: PackageManifest;
}>;

/**
 * Enough for the baseline and head of a few open reviews, the current Apply, and the project
 * slices of many Promote previews. Each slice is its own entry. The byte bound below limits the
 * memory.
 */
const CACHE_ENTRIES = 64;

/** Frees the memory of a package that no call reads for a while, also on an idle main. */
const CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * The parsed package takes a few times the bytes of its files. This bound on file bytes keeps
 * the cache to a few hundred MB. A larger package is read again on each call.
 */
const CACHE_MAX_SOURCE_BYTES = 128 * 1024 * 1024;

/** Counts the bytes that a read takes from its source, so the cache can weigh the result. */
function countingSource(source: PackageFileSource): {
	source: PackageFileSource;
	bytes: () => number;
} {
	let bytes = 0;
	return {
		source: {
			listEntries: async () => await source.listEntries(),
			readFile: async (entryPath) => {
				const content = await source.readFile(entryPath);
				bytes += content.byteLength;
				return content;
			},
		},
		bytes: () => bytes,
	};
}

function freezeNamed(value: object, filePath: string): void {
	try {
		deepFreeze(value);
	} catch (cause) {
		if (!(cause instanceof RangeError)) throw cause;
		throw nestedTooDeeply(filePath, cause);
	}
}

/**
 * Freezes a derived package so callers cannot change a shared result. Each entity is frozen on
 * its own, so an entity nested too deeply to freeze gets an error that names its file.
 */
export function freezeDerivedPackage(value: DerivedPackage | null): DerivedPackage | null {
	if (value === null) return null;
	const { inventory, manifest } = value;
	// Every entity list has a `path`, so a new list cannot skip the freeze.
	const lists: Record<keyof PackageDirectoryInventory, ReadonlyArray<{ path: string }>> = inventory;
	for (const entities of Object.values(lists)) {
		for (const entity of entities) freezeNamed(entity, entity.path);
		Object.freeze(entities);
	}
	freezeNamed(manifest, 'manifest.json');
	Object.freeze(inventory);
	return Object.freeze(value);
}

@Service()
export class DerivedPackageReader {
	/**
	 * `null` is a source without a package. The wrapper keeps it apart from a miss. A cached
	 * inventory keeps the credential data that the credential types allowed when it was read.
	 * A type that is missing then keeps less data, and every value comes from the branch.
	 */
	private readonly cache = new LRUCache<string, { value: DerivedPackage | null; bytes: number }>({
		max: CACHE_ENTRIES,
		maxSize: CACHE_MAX_SOURCE_BYTES,
		sizeCalculation: ({ bytes }) => Math.max(bytes, 1),
		ttl: CACHE_TTL_MS,
		ttlAutopurge: true,
		updateAgeOnGet: true,
	});

	/** Lets concurrent cold reads of one key share a single read. */
	private readonly pending = new Map<string, Promise<DerivedPackage | null>>();

	constructor(
		private readonly inventoryReader: PackageDirectoryInventoryReader,
		private readonly instanceSettings: InstanceSettings,
		private readonly credentialExtractor: CredentialRequirementsExtractor,
		private readonly dataTableExtractor: DataTableRequirementsExtractor,
		private readonly variableExtractor: VariableRequirementsExtractor,
		private readonly tagExtractor: TagRequirementsExtractor,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	/** Serves `cacheKey` from the cache, or from a read in flight, before it calls `loadSource`. */
	private async readShared(
		cacheKey: string,
		loadSource: () => Promise<PackageFileSource>,
	): Promise<DerivedPackage | null> {
		const cached = this.cache.get(cacheKey);
		if (cached) return cached.value;

		const pending = this.pending.get(cacheKey);
		if (pending) return await pending;

		const read = this.readAndCache(cacheKey, loadSource).finally(() => {
			this.pending.delete(cacheKey);
		});
		this.pending.set(cacheKey, read);
		return await read;
	}

	private async readAndCache(
		cacheKey: string,
		loadSource: () => Promise<PackageFileSource>,
	): Promise<DerivedPackage | null> {
		const counted = countingSource(await loadSource());
		const value = freezeDerivedPackage(await this.read(counted.source));
		// A result above `maxSize` is not stored.
		this.cache.set(cacheKey, { value, bytes: counted.bytes() });
		return value;
	}

	/**
	 * Derives the package at a commit once, and shares the result with later reads of the commit.
	 * A cache hit, or a read of the commit in flight, does not call `readFiles`, so it skips the
	 * Git read. `null` when the commit holds no package. `projectId` keeps the slice of a project
	 * apart from the whole package in the cache.
	 */
	async readAtCommit(
		{ commitSha, projectId }: Omit<CommitPackageFiles, 'files'>,
		readFiles: () => Promise<ReadonlyMap<string, Buffer>>,
	): Promise<DerivedPackage | null> {
		return await this.readShared(commitPackageCacheKey(commitSha, projectId), async () =>
			commitFileSource(await readFiles()),
		);
	}

	/**
	 * The package at a commit for an Apply, which needs one. The reader that it returns gives the
	 * derived manifest, so the importer reads what the preview shows. Only a data table without a
	 * file is left out, because the importer rejects it. The Apply check lists it instead. When data
	 * tables are off, it stays, so that the importer stops the Apply.
	 */
	async readCommit(
		commit: CommitPackageFiles,
	): Promise<DerivedPackage & { reader: GitCommitPackageReader }> {
		const derived = await this.readAtCommit(commit, async () => commit.files);
		// The commit holds no entity files.
		if (!derived) throw new BadRequestError(NO_APPLY_PACKAGE_MESSAGE);
		const manifest = this.moduleRegistry.isActive('data-table')
			? dataTablesWithFileOnly(derived.manifest)
			: derived.manifest;
		return { ...derived, reader: new GitCommitPackageReader(commit.files, manifest) };
	}

	/** Derives the package of any file source, without the cache. */
	async read(source: PackageFileSource): Promise<DerivedPackage | null> {
		const inventory = await this.inventoryReader.read(source, { includeTags: true });
		// A source without entity files holds no package, for example a new repository with a README.
		if (isEmptyInventory(inventory)) return null;

		// Apply reads the metadata file of each workflow. Check it here, so Promote fails first.
		for (const workflow of inventory.workflows) {
			await readWorkflowMetadataFile(source, entryTarget(workflow.path));
		}
		const header: DerivedPackageHeader = {
			packageFormatVersion: FORMAT_VERSION,
			sourceN8nVersion: getN8nVersion(),
			sourceId: this.instanceSettings.instanceId,
		};

		let manifest: PackageManifest;
		try {
			manifest = derivePackage(inventory, header, {
				credential: this.credentialExtractor,
				dataTable: this.dataTableExtractor,
				variable: this.variableExtractor,
				tag: this.tagExtractor,
			});
		} catch (cause) {
			// The entity schemas are looser than the manifest schema, for example a node
			// credential with an empty type key passes `workflow.json` but not the requirement row.
			if (!(cause instanceof ZodError)) throw cause;
			const issues = cause.issues.map(({ message }) => message).join('; ');
			throw new UserError(`Package files do not form a valid package: ${issues}`, { cause });
		}

		return { inventory, manifest };
	}
}

function dataTablesWithFileOnly(manifest: PackageManifest): PackageManifest {
	const withFile = new Set((manifest.dataTables ?? []).map(({ id }) => id));
	const required = manifest.requirements?.dataTables ?? [];
	if (required.every(({ id }) => withFile.has(id))) return manifest;
	return {
		...manifest,
		requirements: {
			...manifest.requirements,
			dataTables: required.filter(({ id }) => withFile.has(id)),
		},
	};
}

function isEmptyInventory(inventory: PackageDirectoryInventory): boolean {
	return [
		inventory.projects,
		inventory.workflows,
		inventory.folders,
		inventory.credentials,
		inventory.variables,
		inventory.dataTables,
		inventory.tags,
	].every((entities) => entities.length === 0);
}
