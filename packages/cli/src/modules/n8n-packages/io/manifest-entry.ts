import type { SerializedWorkflow, SerializedWorkflowMetadata } from '@n8n/api-types';

import { BadRequestError } from '@n8n/errors';

import { formatEntityFile } from './entity-file-format';
import type { PackageWriter } from './package-writer';
import { generateSlug } from './slug.utils';
import { PackageExportBlockedError } from '../entities/package-export.errors';
import type {
	ManifestEntry,
	PackageManifest,
	WorkflowManifestEntry,
} from '../spec/manifest.schema';
import {
	packageSkillName,
	type SerializedSkillFiles,
} from '../spec/serialized/skill-snapshot.schema';
import { skillIdSchema, type SkillPlacement } from '../spec/serialized/skill.schema';

/**
 * Derived from the manifest so a new collection cannot ship without a
 * directory, a file name, and a fallback slug below.
 */
export type ManifestEntityCollection = {
	[K in keyof PackageManifest]-?: NonNullable<PackageManifest[K]> extends ManifestEntry[]
		? K
		: never;
}[keyof PackageManifest];

/**
 * Import derives a project's scope and a workflow's parent folder from these
 * path segments, so they are part of the package contract.
 */
export const PACKAGE_ENTITY_LAYOUT = {
	preferences: { directory: 'preferences', fileName: 'preference.json' },
	projects: { directory: 'projects', fileName: 'project.json' },
	folders: { directory: 'folders', fileName: 'folder.json' },
	workflows: { directory: 'workflows', fileName: 'workflow.json' },
	agents: { directory: 'agents', fileName: 'agent.json' },
	skills: { directory: 'skills', fileName: 'skill.json' },
	credentials: { directory: 'credentials', fileName: 'credential.json' },
	dataTables: { directory: 'data-tables', fileName: 'data-table.json' },
	variables: { directory: 'variables', fileName: 'variable.json' },
	tags: { directory: 'tags', fileName: 'tag.json' },
} as const satisfies Record<ManifestEntityCollection, { directory: string; fileName: string }>;

// Hyphens delimit the slug and ID in exported directory names.
// Unsafe ID characters become uppercase .XX UTF-8 byte escapes.
// Promotions decode these paths from Git, so keep the format stable.
const UNSAFE_ID_CHARACTER = /[^A-Za-z0-9_]/gu;
const ESCAPED_ID_BYTES = /(?:\.[0-9A-F]{2})+/g;

// Keep generated entity directory names within the common 255-character filesystem limit.
const MAX_PATH_SEGMENT_LENGTH = 255;

/** Keeps the leaf from starting with a hyphen when a name slugifies to nothing. */
const FALLBACK_SLUGS = {
	preferences: 'preference',
	projects: 'project',
	folders: 'folder',
	workflows: 'workflow',
	agents: 'agent',
	skills: 'skill',
	credentials: 'credential',
	dataTables: 'data-table',
	variables: 'variable',
	tags: 'tag',
} as const satisfies Record<ManifestEntityCollection, string>;

export function packageDirectory(
	collection: ManifestEntityCollection,
	basePrefix?: string,
): string {
	const { directory } = PACKAGE_ENTITY_LAYOUT[collection];
	return basePrefix ? `${basePrefix}/${directory}` : directory;
}

/**
 * Inside the owner project's target when that project is part of the export,
 * otherwise the top-level collection directory.
 */
export function projectScopedDirectory(
	collection: ManifestEntityCollection,
	ownerProjectId: string | undefined,
	projectTargetsById: Map<string, string> | undefined,
): string {
	const prefix = ownerProjectId ? projectTargetsById?.get(ownerProjectId) : undefined;
	return packageDirectory(collection, prefix);
}

// A loose package has a destination project but no project entry to name its directory.
export const LOOSE_PROJECT_SKILLS = packageDirectory('skills', 'project');

export function skillPlacement(target: string, projects: ManifestEntry[] = []): SkillPlacement {
	const directory = target.substring(0, target.lastIndexOf('/'));
	if (directory === packageDirectory('skills')) return { scope: 'instance' };
	if (!projects.length && directory === LOOSE_PROJECT_SKILLS) return { scope: 'project' };
	const owners = projects.filter(
		(project) => directory === packageDirectory('skills', project.target),
	);
	if (owners.length !== 1) {
		throw new BadRequestError(`Skill placement at ${target} must identify exactly one scope.`);
	}
	return { scope: 'project', sourceProjectId: owners[0].id };
}

export function entityFilePath(collection: ManifestEntityCollection, target: string): string {
	return `${target}/${PACKAGE_ENTITY_LAYOUT[collection].fileName}`;
}

/** Metadata files share the workflow target and have no manifest entry. */
export const WORKFLOW_METADATA_FILE_NAME = 'workflow-metadata.json';

export function workflowMetadataFilePath(target: string): string {
	return `${target}/${WORKFLOW_METADATA_FILE_NAME}`;
}

export const SKILL_METADATA_FILE_NAME = 'skill-metadata.json';

export function skillMetadataFilePath(target: string): string {
	return `${target}/${SKILL_METADATA_FILE_NAME}`;
}

export function agentMetadataFilePath(target: string): string {
	return `${target}/agent-metadata.json`;
}

function encodeIdSegment(id: string): string {
	return id.replace(UNSAFE_ID_CHARACTER, (character) =>
		Buffer.from(character).toString('hex').toUpperCase().replace(/../g, '.$&'),
	);
}

export function entityIdOfSegment(segment: string): string {
	return segment
		.slice(segment.lastIndexOf('-') + 1)
		.replace(ESCAPED_ID_BYTES, (escaped) =>
			Buffer.from(escaped.replace(/\./g, ''), 'hex').toString(),
		);
}

/**
 * Skill IDs follow the skill ref ID rule, which allows hyphens. No reader takes a skill ID
 * from its path: import reads it from the manifest, and promotions carry no skills.
 */
function idPathSegment(
	collection: ManifestEntityCollection,
	entity: { id: string; name: string },
): string {
	if (collection !== 'skills') return encodeIdSegment(entity.id);
	if (!skillIdSchema.safeParse(entity.id).success) {
		throw new PackageExportBlockedError(
			`${collection} entry "${entity.name}" has an id that cannot be used as a path segment. Export aborted.`,
			{
				description: `Id "${entity.id}" may contain only letters, digits, underscores, and hyphens.`,
			},
		);
	}
	return entity.id;
}

export function createManifestEntry(
	collection: ManifestEntityCollection,
	baseDir: string,
	entity: { id: string; name: string },
): ManifestEntry {
	const slug = generateSlug(entity.name, FALLBACK_SLUGS[collection]);
	const pathSegment = `${slug}-${idPathSegment(collection, entity)}`;
	if (pathSegment.length > MAX_PATH_SEGMENT_LENGTH) {
		throw new PackageExportBlockedError(
			`${collection} entry "${entity.name}" creates a path segment longer than ${MAX_PATH_SEGMENT_LENGTH} characters. Shorten the entity name and retry the export.`,
			{
				description: `The generated path segment has ${pathSegment.length} characters.`,
			},
		);
	}

	return { id: entity.id, name: entity.name, target: `${baseDir}/${pathSegment}` };
}

export async function writeManifestEntry(
	writer: PackageWriter,
	collection: ManifestEntityCollection,
	baseDir: string,
	entity: { id: string; name: string },
	serialized: unknown,
): Promise<ManifestEntry> {
	const entry = createManifestEntry(collection, baseDir, entity);
	await writer.writeDirectory(entry.target);
	await writer.writeFile(entityFilePath(collection, entry.target), formatEntityFile(serialized));
	return entry;
}

export async function writeSkillManifestEntry(
	writer: PackageWriter,
	baseDir: string,
	skill: SerializedSkillFiles,
): Promise<ManifestEntry> {
	const entity = { id: skill.id, name: packageSkillName(skill) };
	const { snapshots, ...metadata } = skill;
	const entry = await writeManifestEntry(writer, 'skills', baseDir, entity, { snapshots });
	await writer.writeFile(skillMetadataFilePath(entry.target), formatEntityFile(metadata));
	return entry;
}

export async function writeWorkflowManifestEntry(
	writer: PackageWriter,
	baseDir: string,
	workflow: { id: string; name: string },
	content: SerializedWorkflow,
	metadata: SerializedWorkflowMetadata,
): Promise<WorkflowManifestEntry> {
	const entry = await writeManifestEntry(writer, 'workflows', baseDir, workflow, content);
	await writer.writeFile(
		workflowMetadataFilePath(entry.target),
		JSON.stringify(metadata, null, '\t'),
	);
	return { ...entry, isArchived: content.isArchived };
}
