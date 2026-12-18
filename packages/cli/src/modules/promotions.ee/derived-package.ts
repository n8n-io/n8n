import { getN8nVersion } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { BadRequestError, UserError } from '@n8n/errors';
import { deepFreeze } from '@n8n/utils/object/deep-freeze';
import { LRUCache } from 'lru-cache';
import { InstanceSettings } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import path from 'node:path';
import { z, ZodError } from 'zod';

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
import { readWorkflowMetadataFile } from '@/modules/n8n-packages';
import { FORMAT_VERSION, MANIFEST_FILE } from '@/modules/n8n-packages/spec/constants';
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
	packageFormatVersion: '1';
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

const branchManifestVersionSchema = z.object({
	packageFormatVersion: z.string(),
});

/**
 * What the slice of a project leaves out of the branch. A read of a slice needs it, because a
 * credential file of another project is not in the slice.
 */
export type SliceOutside = Readonly<{
	/** The ids of the credentials that the branch holds in the folder of another project. */
	credentialIds: ReadonlySet<string>;
}>;

const NO_SLICE_OUTSIDE: SliceOutside = { credentialIds: new Set() };

/**
 * The names that the exporting instance wrote into the requirement rows of `manifest.json`.
 * They only label a dependency that the branch holds no file for: a damaged or missing name
 * leaves the id. Only the read of a project slice also reads the credential types.
 */
export interface CommittedNames {
	credentials: ReadonlyMap<string, string>;
	workflows: ReadonlyMap<string, string>;
	dataTables: ReadonlyMap<string, string>;
	/**
	 * A slice leaves out the credential files of other projects. The type of such a credential
	 * comes from its committed row, as the type in its file would. A credential that no project
	 * of the branch holds has no row here, so its type is the type in the workflow, as in Apply.
	 */
	credentialTypes?: ReadonlyMap<string, string>;
}

const NO_COMMITTED_NAMES: CommittedNames = {
	credentials: new Map(),
	workflows: new Map(),
	dataTables: new Map(),
};

const committedNameRowSchema = z.object({ id: z.string(), name: z.string().min(1) });
const committedTypeRowSchema = z.object({ id: z.string(), type: z.string().min(1) });

function committedNames(wire: unknown, outside?: SliceOutside): CommittedNames {
	const requirements = z
		.object({ requirements: z.record(z.string(), z.unknown()) })
		.safeParse(wire);
	if (!requirements.success) return NO_COMMITTED_NAMES;
	const namesOf = (kind: string) => {
		const rows = requirements.data.requirements[kind];
		const names = new Map<string, string>();
		for (const row of Array.isArray(rows) ? rows : []) {
			const parsed = committedNameRowSchema.safeParse(row);
			if (parsed.success) names.set(parsed.data.id, parsed.data.name);
		}
		return names;
	};
	const credentialTypes = new Map<string, string>();
	const credentialRows = requirements.data.requirements.credentials;
	for (const row of outside && Array.isArray(credentialRows) ? credentialRows : []) {
		const parsed = committedTypeRowSchema.safeParse(row);
		if (parsed.success && outside?.credentialIds.has(parsed.data.id)) {
			credentialTypes.set(parsed.data.id, parsed.data.type);
		}
	}
	return {
		credentials: namesOf('credentials'),
		workflows: namesOf('workflows'),
		dataTables: namesOf('dataTables'),
		...(outside ? { credentialTypes } : {}),
	};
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
	names: CommittedNames,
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
	for (const { credentialId, credentialType } of credentialExtracted) {
		if (!credentialTypeById.has(credentialId)) credentialTypeById.set(credentialId, credentialType);
	}
	const credentials: PackageCredentialRequirement[] = [
		...groupRequirementUsage(credentialExtracted, ({ credentialId }) => credentialId),
	].map(([id, { usedBy }]) => {
		const file = credentialsById.get(id);
		const row = {
			id,
			name: file?.name ?? names.credentials.get(id) ?? id,
			type: file?.type ?? names.credentialTypes?.get(id) ?? credentialTypeById.get(id),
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
		name: dataTablesById.get(id)?.name ?? names.dataTables.get(id) ?? id,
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
		const name = workflowsById.get(id)?.name ?? names.workflows.get(id);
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
		nodeTypes,
	});
}

export function derivePackage(
	inventory: PackageDirectoryInventory,
	header: DerivedPackageHeader,
	extractors: RequirementExtractors,
	names: CommittedNames = NO_COMMITTED_NAMES,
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

	const requirements = deriveRequirements(inventory, extractors, names);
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
	/** What the slice leaves out. Omitted for a slice, it leaves out no credential file. */
	outside?: SliceOutside;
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
	) {}

	/**
	 * Derives the package of any file source, without the cache. `sourceId` is the instance that
	 * reads the branch, not the one that exported it. Set `outside` when the source holds the slice
	 * of one project.
	 */
	async read(
		source: PackageFileSource,
		{ outside }: { outside?: SliceOutside } = {},
	): Promise<DerivedPackage | null> {
		return await this.readUncached(source, outside);
	}

	/** Serves `cacheKey` from the cache, or from a read in flight, before it calls `loadSource`. */
	private async readShared(
		cacheKey: string,
		loadSource: () => Promise<{ source: PackageFileSource; outside?: SliceOutside }>,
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
		loadSource: () => Promise<{ source: PackageFileSource; outside?: SliceOutside }>,
	): Promise<DerivedPackage | null> {
		const { source, outside } = await loadSource();
		const counted = countingSource(source);
		const value = freezeDerivedPackage(await this.readUncached(counted.source, outside));
		// A result above `maxSize` is not stored.
		this.cache.set(cacheKey, { value, bytes: counted.bytes() });
		return value;
	}

	/**
	 * Derives the package at a commit once, and shares the result with later reads of the commit.
	 * A cache hit, or a read of the commit in flight, does not call `readFiles`, so it skips the
	 * Git read. `null` when the commit holds no package. A slice also calls `readOutside`, for the
	 * credentials that the branch holds in other projects.
	 */
	async readAtCommit(
		{ commitSha, projectId }: Omit<CommitPackageFiles, 'files' | 'outside'>,
		readFiles: () => Promise<ReadonlyMap<string, Buffer>>,
		readOutside?: () => Promise<SliceOutside>,
	): Promise<DerivedPackage | null> {
		return await this.readShared(commitPackageCacheKey(commitSha, projectId), async () => ({
			source: commitFileSource(await readFiles()),
			outside: projectId === undefined ? undefined : ((await readOutside?.()) ?? NO_SLICE_OUTSIDE),
		}));
	}

	/**
	 * The package at a commit for an Apply, which needs one. The reader that it returns gives the
	 * derived manifest, so the importer reads what the preview shows.
	 */
	async readCommit(
		commit: CommitPackageFiles,
	): Promise<DerivedPackage & { reader: GitCommitPackageReader }> {
		const derived = await this.readAtCommit(
			commit,
			async () => commit.files,
			async () => commit.outside ?? NO_SLICE_OUTSIDE,
		);
		// The commit holds no manifest.json and no entity files.
		if (!derived) throw new BadRequestError(NO_APPLY_PACKAGE_MESSAGE);
		return { ...derived, reader: new GitCommitPackageReader(commit.files, derived.manifest) };
	}

	private async readUncached(
		source: PackageFileSource,
		outside?: SliceOutside,
	): Promise<DerivedPackage | null> {
		const entries = await source.listEntries();

		if (!entries.includes(MANIFEST_FILE)) {
			// A new repository can hold files such as README.md and no package yet.
			const inventory = await this.inventoryReader.read(source, { includeTags: true });
			if (isEmptyInventory(inventory)) return null;
			throw new UserError(`Package is missing ${MANIFEST_FILE}.`);
		}

		const wire = jsonParse<unknown>((await source.readFile(MANIFEST_FILE)).toString('utf-8'), {
			errorMessage: `Package ${MANIFEST_FILE} is not valid JSON.`,
		});

		let packageFormatVersion: string;
		try {
			({ packageFormatVersion } = branchManifestVersionSchema.parse(wire));
		} catch (cause) {
			if (cause instanceof ZodError) {
				throw new UserError(`Package ${MANIFEST_FILE} does not contain packageFormatVersion.`, {
					cause,
				});
			}
			throw cause;
		}

		if (packageFormatVersion !== FORMAT_VERSION) {
			throw new UserError(
				`Package ${MANIFEST_FILE} has package format version "${packageFormatVersion}", which is not supported.`,
			);
		}

		const inventory = await this.inventoryReader.read(source, { includeTags: true });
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
			manifest = derivePackage(
				inventory,
				header,
				{
					credential: this.credentialExtractor,
					dataTable: this.dataTableExtractor,
					variable: this.variableExtractor,
					tag: this.tagExtractor,
				},
				committedNames(wire, outside),
			);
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
