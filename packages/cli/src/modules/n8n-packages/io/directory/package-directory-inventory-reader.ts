import {
	type SerializedCredential,
	serializedCredentialSchema,
	type SerializedDataTable,
	type SerializedFolder,
	serializedDataTableSchema,
	serializedFolderSchema,
	type SerializedProject,
	serializedProjectSchema,
	type SerializedTag,
	serializedTagSchema,
	type SerializedVariable,
	serializedVariableSchema,
	serializedWorkflowSchema,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { jsonParse } from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import type { z } from 'zod';
import { ZodError } from 'zod';

import { CredentialTypes } from '@/credential-types';

import type { PackageCustomFieldValues } from '../../entities/custom-field/custom-field.types';
import { dropUnshareableCredentialData } from '../../entities/credential/credential-shareable-values';
import {
	WorkflowSerializer,
	type WorkflowPackageContent,
} from '../../entities/workflow/workflow.serializer';
import { CUSTOM_FIELDS_FILE } from '../../spec/constants';
import {
	packageCustomFieldDefinitionsSchema,
	type PackageCustomFieldDefinition,
} from '../../spec/requirements.schema';
import { PACKAGE_ENTITY_LAYOUT } from '../manifest-entry';
import type { PackageReader } from '../package-reader';

/** Listing and reads only. The inventory never needs a manifest. */
export type PackageFileSource = Pick<PackageReader, 'listEntries' | 'readFile'>;

export interface InventoryProject extends SerializedProject {
	/** Directory that holds `project.json`. */
	path: string;
}

export interface InventoryWorkflow {
	path: string;
	projectId: string;
	id: string;
	name: string;
	/** From `workflow.json`. Not on `WorkflowPackageContent`: the importer uses that type. */
	tagIds: string[];
	customFields?: PackageCustomFieldValues;
	content: WorkflowPackageContent;
}

export interface InventoryFolder {
	path: string;
	projectId: string;
	folder: SerializedFolder;
}

export interface InventoryCredential {
	path: string;
	/** `null` when the file is outside every project. */
	projectId: string | null;
	credential: SerializedCredential;
}

export interface InventoryVariable {
	path: string;
	/** `null` when the file is outside every project. */
	projectId: string | null;
	variable: SerializedVariable;
}

export interface InventoryDataTable {
	path: string;
	dataTable: SerializedDataTable;
}

export interface InventoryTag {
	path: string;
	tag: SerializedTag;
}

export interface InventoryCustomField {
	path: string;
	definition: PackageCustomFieldDefinition;
}

export interface PackageDirectoryInventory {
	projects: InventoryProject[];
	workflows: InventoryWorkflow[];
	folders: InventoryFolder[];
	credentials: InventoryCredential[];
	variables: InventoryVariable[];
	dataTables: InventoryDataTable[];
	tags: InventoryTag[];
	customFields: InventoryCustomField[];
}

type EntityKind =
	| 'projects'
	| 'workflows'
	| 'folders'
	| 'credentials'
	| 'variables'
	| 'dataTables'
	| 'tags';

const KIND_BY_FILE_NAME: Record<string, EntityKind> = {
	[PACKAGE_ENTITY_LAYOUT.projects.fileName]: 'projects',
	[PACKAGE_ENTITY_LAYOUT.workflows.fileName]: 'workflows',
	[PACKAGE_ENTITY_LAYOUT.folders.fileName]: 'folders',
	[PACKAGE_ENTITY_LAYOUT.credentials.fileName]: 'credentials',
	[PACKAGE_ENTITY_LAYOUT.variables.fileName]: 'variables',
	[PACKAGE_ENTITY_LAYOUT.dataTables.fileName]: 'dataTables',
	[PACKAGE_ENTITY_LAYOUT.tags.fileName]: 'tags',
};

const LABELS: Record<EntityKind, string> = {
	projects: 'project',
	workflows: 'workflow',
	folders: 'folder',
	credentials: 'credential',
	variables: 'variable',
	dataTables: 'data table',
	tags: 'tag',
};

interface EntityFile {
	path: string;
	kind: EntityKind;
	/** `projects/<dir>` when the file is inside a project directory. */
	projectDir: string | null;
	/** Path segments after the project directory, or all segments at the top level. */
	segments: string[];
}

/**
 * Reads the projects, workflows, folders, credentials, variables, data tables and
 * tags of a package from its entity files. The directory layout decides which project a
 * file belongs to; the file content supplies every id and name.
 * `manifest.json` and other files are ignored.
 */
@Service()
export class PackageDirectoryInventoryReader {
	constructor(
		private readonly workflowSerializer: WorkflowSerializer,
		private readonly credentialTypes: CredentialTypes,
	) {}

	/**
	 * Tag files are read only with `includeTags`. The derived promotion package reads them,
	 * so a damaged tag file stops a promotion Apply and names the file.
	 */
	async read(
		source: PackageFileSource,
		options: { includeTags?: boolean } = {},
	): Promise<PackageDirectoryInventory> {
		const entries = await source.listEntries();
		const files = entries.sort().flatMap((path) => classify(path) ?? []);

		const projects = await this.readProjects(source, files);
		const projectIdByDir = new Map(projects.map((project) => [project.path, project.id]));

		const projectIdOf = (file: EntityFile): string | null => {
			if (file.projectDir === null) return null;
			const projectId = projectIdByDir.get(file.projectDir);
			if (projectId === undefined) {
				throw new UserError(
					`Package file at ${file.path} is inside "${file.projectDir}", which has no ${PACKAGE_ENTITY_LAYOUT.projects.fileName}.`,
				);
			}
			return projectId;
		};

		return {
			projects,
			workflows: await this.readWorkflows(source, files, projectIdOf),
			folders: await this.readFolders(source, files, projectIdOf),
			credentials: await this.readCredentials(source, files, projectIdOf),
			variables: await this.readVariables(source, files, projectIdOf),
			dataTables: await this.readDataTables(source, files, projectIdOf),
			tags: options.includeTags ? await this.readTags(source, files) : [],
			customFields: entries.includes(CUSTOM_FIELDS_FILE) ? await this.readCustomFields(source) : [],
		};
	}

	private async readCustomFields(source: PackageFileSource): Promise<InventoryCustomField[]> {
		const raw = await source.readFile(CUSTOM_FIELDS_FILE);
		const wire = jsonParse<unknown>(raw.toString('utf-8'), {
			errorMessage: `Package file at ${CUSTOM_FIELDS_FILE} is not valid JSON.`,
		});
		const result = packageCustomFieldDefinitionsSchema.safeParse(wire);
		if (!result.success) {
			throw new UserError(`Package file at ${CUSTOM_FIELDS_FILE} failed schema validation.`, {
				cause: result.error,
			});
		}
		return result.data.map((definition) => ({ path: CUSTOM_FIELDS_FILE, definition }));
	}

	private async readProjects(
		source: PackageFileSource,
		files: EntityFile[],
	): Promise<InventoryProject[]> {
		const projects: InventoryProject[] = [];
		const pathById = new Map<string, string>();

		for (const file of files.filter((f) => f.kind === 'projects')) {
			if (file.projectDir === null || file.segments.length !== 1) {
				throw unsupportedLocation(file);
			}
			const project = await this.readEntity(source, file, serializedProjectSchema);
			assertUnclaimed(pathById, project.id, 'project id', file.path);
			projects.push({ path: file.projectDir, ...project });
		}

		return projects;
	}

	private async readWorkflows(
		source: PackageFileSource,
		files: EntityFile[],
		projectIdOf: (file: EntityFile) => string | null,
	): Promise<InventoryWorkflow[]> {
		const workflows: InventoryWorkflow[] = [];
		const pathById = new Map<string, string>();

		for (const file of files.filter((f) => f.kind === 'workflows')) {
			if (!isWorkflowLocation(file.segments)) throw unsupportedLocation(file);
			const projectId = projectIdOf(file);
			if (projectId === null) {
				throw new UserError(`Package workflow file at ${file.path} is not inside a project.`);
			}

			const serialized = await this.readEntity(source, file, serializedWorkflowSchema);
			assertUnclaimed(pathById, serialized.id, 'workflow id', file.path);
			workflows.push({
				path: file.path,
				projectId,
				id: serialized.id,
				name: serialized.name,
				tagIds: serialized.tagIds ?? [],
				...(serialized.customFields ? { customFields: serialized.customFields } : {}),
				content: namedOnOverflow(file, () => this.workflowSerializer.deserialize(serialized)),
			});
		}

		return workflows;
	}

	private async readFolders(
		source: PackageFileSource,
		files: EntityFile[],
		projectIdOf: (file: EntityFile) => string | null,
	): Promise<InventoryFolder[]> {
		const folders: InventoryFolder[] = [];
		const pathById = new Map<string, string>();

		for (const file of files.filter((f) => f.kind === 'folders')) {
			if (!isFolderLocation(file.segments)) throw unsupportedLocation(file);
			const projectId = projectIdOf(file);
			if (projectId === null) {
				throw new UserError(`Package folder file at ${file.path} is not inside a project.`);
			}
			const folder = await this.readEntity(source, file, serializedFolderSchema);
			assertUnclaimed(pathById, folder.id, 'folder id', file.path);
			folders.push({ path: file.path, projectId, folder });
		}

		return folders;
	}

	private async readCredentials(
		source: PackageFileSource,
		files: EntityFile[],
		projectIdOf: (file: EntityFile) => string | null,
	): Promise<InventoryCredential[]> {
		const credentials: InventoryCredential[] = [];
		const pathById = new Map<string, string>();

		for (const file of files.filter((f) => f.kind === 'credentials')) {
			if (!isCollectionLocation(file.segments, 'credentials')) throw unsupportedLocation(file);
			// The Apply preview shows this data in the editor, so it follows the same rule as the import.
			const serialized = await this.readEntity(source, file, serializedCredentialSchema);
			const { credential } = namedOnOverflow(file, () =>
				dropUnshareableCredentialData(serialized, this.credentialTypes),
			);
			assertUnclaimed(pathById, credential.id, 'credential id', file.path);
			credentials.push({ path: file.path, projectId: projectIdOf(file), credential });
		}

		return credentials;
	}

	private async readVariables(
		source: PackageFileSource,
		files: EntityFile[],
		projectIdOf: (file: EntityFile) => string | null,
	): Promise<InventoryVariable[]> {
		const variables: InventoryVariable[] = [];
		const pathByName = new Map<string, string>();

		for (const file of files.filter((f) => f.kind === 'variables')) {
			if (!isCollectionLocation(file.segments, 'variables')) throw unsupportedLocation(file);
			const projectId = projectIdOf(file);
			const variable = await this.readEntity(source, file, serializedVariableSchema);
			assertUnclaimed(
				pathByName,
				JSON.stringify([projectId, variable.name]),
				'variable name in one scope',
				file.path,
				`${projectId ?? ''}/${variable.name}`,
			);
			variables.push({ path: file.path, projectId, variable });
		}

		return variables;
	}

	private async readDataTables(
		source: PackageFileSource,
		files: EntityFile[],
		projectIdOf: (file: EntityFile) => string | null,
	): Promise<InventoryDataTable[]> {
		const dataTables: InventoryDataTable[] = [];
		const pathById = new Map<string, string>();
		const pathByColumnId = new Map<string, string>();

		for (const file of files.filter((f) => f.kind === 'dataTables')) {
			if (!isCollectionLocation(file.segments, 'dataTables')) throw unsupportedLocation(file);
			// Nothing reads the owner, but a project directory still needs its project file.
			projectIdOf(file);
			const dataTable = await this.readEntity(source, file, serializedDataTableSchema);
			assertUnclaimed(pathById, dataTable.id, 'data table id', file.path);
			for (const { id } of dataTable.columns) {
				if (id) assertUnclaimed(pathByColumnId, id, 'data table column id', file.path);
			}
			dataTables.push({ path: file.path, dataTable });
		}

		return dataTables;
	}

	private async readTags(source: PackageFileSource, files: EntityFile[]): Promise<InventoryTag[]> {
		const tags: InventoryTag[] = [];
		const pathById = new Map<string, string>();

		for (const file of files.filter((f) => f.kind === 'tags')) {
			// Tags live only at the package root (`tags/<dir>/tag.json`), never under a project.
			if (file.projectDir !== null || !isCollectionLocation(file.segments, 'tags')) {
				throw unsupportedLocation(file);
			}
			const tag = await this.readEntity(source, file, serializedTagSchema);
			assertUnclaimed(pathById, tag.id, 'tag id', file.path);
			tags.push({ path: file.path, tag });
		}

		return tags;
	}

	private async readEntity<TSchema extends z.ZodType>(
		source: PackageFileSource,
		file: EntityFile,
		schema: TSchema,
	): Promise<z.infer<TSchema>> {
		const label = LABELS[file.kind];
		const raw = await source.readFile(file.path);

		return namedOnOverflow(file, () => {
			const wire = jsonParse<unknown>(raw.toString('utf-8'), {
				errorMessage: `Package ${label} file at ${file.path} is not valid JSON.`,
			});

			try {
				return schema.parse(wire);
			} catch (cause) {
				if (cause instanceof ZodError) {
					throw new UserError(`Package ${label} file at ${file.path} failed schema validation.`, {
						cause,
					});
				}
				throw cause;
			}
		});
	}
}

function classify(path: string): EntityFile | undefined {
	const segments = path.split('/');
	const kind = KIND_BY_FILE_NAME[segments[segments.length - 1]];
	if (kind === undefined) return undefined;

	const projectsDir = PACKAGE_ENTITY_LAYOUT.projects.directory;
	if (segments[0] === projectsDir && segments.length > 2) {
		return {
			path,
			kind,
			projectDir: `${projectsDir}/${segments[1]}`,
			segments: segments.slice(2),
		};
	}
	return { path, kind, projectDir: null, segments };
}

/** `<collection>/<entry>/<file>`, relative to the project directory or the package root. */
function isCollectionLocation(segments: string[], kind: EntityKind): boolean {
	return segments.length === 3 && segments[0] === PACKAGE_ENTITY_LAYOUT[kind].directory;
}

/** `workflows/<entry>/workflow.json`, at the root or under a `folders/<a>/<b>/…` chain of bare slugs. */
function isWorkflowLocation(segments: string[]): boolean {
	if (!isCollectionLocation(segments.slice(-3), 'workflows')) return false;
	const container = segments.slice(0, -3);
	if (container.length === 0) return true; // root workflow
	// A folder chain needs a slug after `folders/`.
	return container[0] === PACKAGE_ENTITY_LAYOUT.folders.directory && container.length >= 2;
}

/** `folders/<a>/folder.json`, or deeper under a `folders/<a>/<b>/…` chain of bare slugs. */
function isFolderLocation(segments: string[]): boolean {
	return segments.length >= 3 && segments[0] === PACKAGE_ENTITY_LAYOUT.folders.directory;
}

function unsupportedLocation(file: EntityFile): UserError {
	return new UserError(
		`Package ${LABELS[file.kind]} file at ${file.path} is not in a supported location.`,
	);
}

/**
 * Recursive parsers and schemas overflow the stack on a very deep file. Name the file instead
 * of a bare `RangeError`, so callers can report it as a damaged package.
 */
function namedOnOverflow<T>(file: EntityFile, read: () => T): T {
	try {
		return read();
	} catch (cause) {
		if (!(cause instanceof RangeError)) throw cause;
		throw new UserError(
			`Package ${LABELS[file.kind]} file at ${file.path} is nested too deeply to read.`,
			{ cause },
		);
	}
}

/** Like {@link assertUnseen}, and names both files that claim the key. */
function assertUnclaimed(
	pathByKey: Map<string, string>,
	key: string,
	label: string,
	filePath: string,
	displayKey = key,
): void {
	const other = pathByKey.get(key);
	if (other !== undefined) {
		const where =
			other === filePath
				? `The file at ${filePath} uses it more than once.`
				: `The files at ${other} and ${filePath} both use it.`;
		throw new UserError(`Package contains a duplicate ${label}: ${displayKey}. ${where}`);
	}
	pathByKey.set(key, filePath);
}

export function assertUnseen(
	seen: Set<string>,
	key: string,
	label: string,
	displayKey = key,
): void {
	if (seen.has(key)) throw new UserError(`Package contains a duplicate ${label}: ${displayKey}`);
	seen.add(key);
}
