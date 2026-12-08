import { getN8nVersion } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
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
import { FORMAT_VERSION, MANIFEST_FILE } from '@/modules/n8n-packages/spec/constants';
import {
	packageManifestSchema,
	type ManifestEntry,
	type PackageManifest,
	type WorkflowManifestEntry,
} from '@/modules/n8n-packages/spec/manifest.schema';
import { mergeRequirementConsumers } from '@/modules/n8n-packages/spec/requirement-consumers';
import type {
	PackageCredentialRequirement,
	PackageDataTableRequirement,
	PackageNodeTypeRequirement,
	PackageRequirementConsumer,
	PackageRequirements,
	PackageTagRequirement,
	PackageVariableRequirement,
	PackageWorkflowRequirement,
} from '@/modules/n8n-packages/spec/requirements.schema';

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

function containerExtractors(): RequirementExtractors {
	return {
		credential: Container.get(CredentialRequirementsExtractor),
		dataTable: Container.get(DataTableRequirementsExtractor),
		variable: Container.get(VariableRequirementsExtractor),
		tag: Container.get(TagRequirementsExtractor),
	};
}

const branchManifestVersionSchema = z.object({
	packageFormatVersion: z.string(),
});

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

function sortEntries<T extends { target: string; id: string }>(
	entries: T[] | undefined,
): T[] | undefined {
	if (!entries) return undefined;
	return [...entries].sort(
		(a, b) => compareStrings(a.target, b.target) || compareStrings(a.id, b.id),
	);
}

function sortRequirementRows<T extends { usedBy: PackageRequirementConsumer[] }>(
	rows: T[] | undefined,
	keyOf: (row: T) => string,
): T[] | undefined {
	if (!rows) return undefined;
	return [...rows]
		.map((row) => ({ ...row, usedBy: mergeRequirementConsumers(row.usedBy) }))
		.sort((a, b) => compareStrings(keyOf(a), keyOf(b)));
}

export function canonicalizeManifest(manifest: PackageManifest): PackageManifest {
	const { requirements } = manifest;
	return {
		...manifest,
		preferences: sortEntries(manifest.preferences),
		projects: sortEntries(manifest.projects),
		folders: sortEntries(manifest.folders),
		workflows: sortEntries(manifest.workflows),
		agents: sortEntries(manifest.agents),
		skills: sortEntries(manifest.skills),
		credentials: sortEntries(manifest.credentials),
		dataTables: sortEntries(manifest.dataTables),
		variables: sortEntries(manifest.variables),
		tags: sortEntries(manifest.tags),
		...(requirements
			? {
					requirements: {
						...requirements,
						credentials: sortRequirementRows(requirements.credentials, ({ id }) => id),
						dataTables: sortRequirementRows(requirements.dataTables, ({ id }) => id),
						workflows: sortRequirementRows(requirements.workflows, ({ id }) => id),
						agents: sortRequirementRows(requirements.agents, ({ id }) => id),
						tags: sortRequirementRows(requirements.tags, ({ id }) => id),
						variables: sortRequirementRows(requirements.variables, ({ name }) => name),
						nodeTypes: sortRequirementRows(
							requirements.nodeTypes,
							({ type, typeVersion }) => `${type}@${typeVersion}`,
						),
					},
				}
			: {}),
	};
}

function compactRequirements(input: PackageRequirements): PackageRequirements | undefined {
	const agents = omitEmpty(input.agents ?? []);
	const credentials = omitEmpty(input.credentials ?? []);
	const dataTables = omitEmpty(input.dataTables ?? []);
	const workflows = omitEmpty(input.workflows ?? []);
	const variables = omitEmpty(input.variables ?? []);
	const tags = omitEmpty(input.tags ?? []);
	const nodeTypes = omitEmpty(input.nodeTypes ?? []);
	const requirements: PackageRequirements = {
		...(agents ? { agents } : {}),
		...(credentials ? { credentials } : {}),
		...(dataTables ? { dataTables } : {}),
		...(workflows ? { workflows } : {}),
		...(variables ? { variables } : {}),
		...(tags ? { tags } : {}),
		...(nodeTypes ? { nodeTypes } : {}),
	};
	return Object.keys(requirements).length > 0 ? requirements : undefined;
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

	const credentialExtracted = inventory.workflows.flatMap((workflow) =>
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
		return {
			id,
			name: file?.name ?? id,
			type: file?.type ?? credentialTypeById.get(id),
			usedBy,
		};
	});

	const dataTableExtracted = inventory.workflows.flatMap((workflow) =>
		extractors.dataTable.extract({ id: workflow.id, nodes: workflow.content.nodes }),
	);
	const dataTables: PackageDataTableRequirement[] = [
		...groupRequirementUsage(dataTableExtracted, ({ dataTableId }) => dataTableId),
	].map(([id, { usedBy }]) => ({
		id,
		name: dataTablesById.get(id)?.name ?? id,
		usedBy,
	}));

	const variableExtracted = inventory.workflows.flatMap((workflow) =>
		extractors.variable.extract({
			id: workflow.id,
			nodes: workflow.content.nodes,
			settings: workflow.content.settings,
		}),
	);
	const variables: PackageVariableRequirement[] = [
		...groupRequirementUsage(variableExtracted, ({ variableName }) => variableName),
	].map(([name, { usedBy }]) => ({ name, usedBy }));

	const workflowExtracted = inventory.workflows.flatMap((workflow) =>
		extractWorkflowRequirements({
			id: workflow.id,
			nodes: workflow.content.nodes,
			settings: workflow.content.settings,
		}),
	);
	const workflows: PackageWorkflowRequirement[] = [
		...groupRequirementUsage(workflowExtracted, ({ referencedWorkflowId }) => referencedWorkflowId),
	].map(([id, { usedBy }]) => {
		const packaged = workflowsById.get(id);
		return {
			id,
			...(packaged ? { name: packaged.name } : {}),
			usedBy,
		};
	});

	const tagExtracted = inventory.workflows.flatMap((workflow) =>
		extractors.tag.extract({
			id: workflow.id,
			tags: workflow.tagIds.map((id) => ({ id, name: tagsById.get(id)?.name ?? id })),
		}),
	);
	const tags: PackageTagRequirement[] = [
		...groupRequirementUsage(tagExtracted, ({ tag }) => tag.id),
	].map(([id, { usedBy }]) => ({
		id,
		name: tagsById.get(id)?.name ?? id,
		// Only workflows carry tags.
		usedBy: usedBy.flatMap((consumer) =>
			consumer.kind === 'workflow' ? [{ kind: consumer.kind, id: consumer.id }] : [],
		),
	}));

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
	extractors: RequirementExtractors = containerExtractors(),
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

@Service()
export class DerivedPackageReader {
	constructor(
		private readonly inventoryReader: PackageDirectoryInventoryReader,
		private readonly instanceSettings: InstanceSettings,
		private readonly credentialExtractor: CredentialRequirementsExtractor,
		private readonly dataTableExtractor: DataTableRequirementsExtractor,
		private readonly variableExtractor: VariableRequirementsExtractor,
		private readonly tagExtractor: TagRequirementsExtractor,
	) {}

	/**
	 * `sourceId` is the instance that reads the branch, not the one that exported it.
	 */
	async read(
		source: PackageFileSource,
	): Promise<{ inventory: PackageDirectoryInventory; manifest: PackageManifest } | null> {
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
			if (!(cause instanceof ZodError)) throw cause;
			const issues = cause.issues.map(({ message }) => message).join('; ');
			throw new UserError(`Package files do not form a valid package: ${issues}`, { cause });
		}

		return { inventory, manifest };
	}
}

function isEmptyInventory(inventory: PackageDirectoryInventory): boolean {
	return Object.values(inventory).every((entities: unknown[]) => entities.length === 0);
}
