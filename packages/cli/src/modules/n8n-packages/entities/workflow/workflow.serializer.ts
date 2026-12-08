import {
	type SerializedWorkflow,
	type SerializedWorkflowMetadata,
	serializedWorkflowMetadataSchema,
	serializedWorkflowSchema,
} from '@n8n/api-types';
import type { WorkflowEntity } from '@n8n/db';
import { Service } from '@n8n/di';
import type { IConnections, INode } from 'n8n-workflow';
import { ZodError } from 'zod';

import { visitWorkflowCredentials } from '../credential/workflow-credential-references';
import { PackageWorkflowInvalidError } from '../package-export.errors';
import { definePackageSerializationPayload } from '../package-serialization.types';
import { compareTagsByName } from '../tag/tag.types';

type WorkflowPackageKeyHandling = {
	id: 'copy';
	createdAt: 'exclude';
	updatedAt: 'exclude';
	name: 'copy';
	description: 'copy';
	active: 'exclude';
	isArchived: 'copy';
	nodes: 'copy';
	connections: 'copy';
	settings: 'copy';
	staticData: 'exclude';
	meta: 'exclude';
	nodeGroups: 'copy';
	tags: 'transform';
	tagMappings: 'exclude';
	shared: 'exclude';
	pinData: 'exclude';
	versionId: 'exclude';
	activeVersionId: 'transform';
	activeVersion: 'exclude';
	versionCounter: 'exclude';
	triggerCount: 'exclude';
	parentFolder: 'transform';
	testRuns: 'exclude';
	sourceWorkflowId: 'exclude';
	ownerUserId: 'exclude';
};

export type WorkflowPackageContent = Pick<
	WorkflowEntity,
	'name' | 'description' | 'nodes' | 'connections' | 'nodeGroups' | 'isArchived' | 'settings'
>;

const serializePayload = definePackageSerializationPayload<
	WorkflowEntity,
	SerializedWorkflow,
	WorkflowPackageKeyHandling
>();

/** The same decisions from the metadata file's side. */
type WorkflowMetadataKeyHandling = Record<
	Exclude<keyof WorkflowPackageKeyHandling, 'versionId' | 'activeVersionId' | 'ownerUserId'>,
	'exclude'
> & {
	versionId: 'copy';
	activeVersionId: 'transform';
	ownerUserId: 'transform';
};

const serializeMetadataPayload = definePackageSerializationPayload<
	WorkflowEntity,
	SerializedWorkflowMetadata,
	WorkflowMetadataKeyHandling
>();

@Service()
export class WorkflowSerializer {
	serialize(workflow: WorkflowEntity, options: { includeTags: boolean }): SerializedWorkflow {
		// Emitted even when empty: on import, a present `tagIds` (incl. `[]`) overwrites
		// taggings to exactly that set, while an absent key leaves them untouched.
		const tags = options.includeTags
			? [...(workflow.tags ?? [])].sort(compareTagsByName)
			: undefined;

		return serializedWorkflowSchema.parse(
			serializePayload({
				id: workflow.id,
				name: workflow.name,
				// Omit an empty description, so an old export keeps its blob hash.
				...(workflow.description ? { description: workflow.description } : {}),
				nodes: this.stripCredentialNames(workflow.nodes),
				connections: workflow.connections,
				settings: workflow.settings ? { ...workflow.settings } : undefined,
				parentFolderId: workflow.parentFolder?.id ?? null,
				isArchived: workflow.isArchived,
				...(workflow.nodeGroups?.length ? { nodeGroups: workflow.nodeGroups } : {}),
				...(tags ? { tagIds: tags.map((tag) => tag.id) } : {}),
			}),
		);
	}

	/**
	 * Drops the display name from each credential reference, inline sub-workflows
	 * included. A node resolves its credential by id and the target backfills the
	 * name on import, so an exported name is only a copy that goes stale.
	 */
	private stripCredentialNames(nodes: INode[]): SerializedWorkflow['nodes'] {
		// Clone so the live entity keeps its names for requirement extraction.
		const copy = structuredClone(nodes);
		visitWorkflowCredentials(copy, (_type, details) => {
			if (details.name === undefined) return false;
			const mutable: { name?: string } = details;
			delete mutable.name;
			return true;
		});
		return copy;
	}

	serializeForExport(
		workflow: WorkflowEntity,
		options: { includeTags: boolean },
		ownerEmail?: string | null,
	) {
		try {
			return [
				this.serialize(workflow, options),
				this.serializeMetadata(workflow, ownerEmail),
			] as const;
		} catch (error) {
			if (!(error instanceof ZodError)) throw error;

			const fields = error.issues
				.slice(0, 10)
				.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
				.join('; ');
			throw new PackageWorkflowInvalidError(
				`Workflow ${workflow.id} cannot be exported because its stored data is invalid (${fields}). Export aborted.`,
				error,
			);
		}
	}

	serializeMetadata(
		workflow: WorkflowEntity,
		ownerEmail?: string | null,
	): SerializedWorkflowMetadata {
		return serializedWorkflowMetadataSchema.parse(
			serializeMetadataPayload({
				versionId: workflow.versionId,
				publishedVersionId: workflow.activeVersionId,
				...(ownerEmail !== undefined ? { ownerEmail } : {}),
			}),
		);
	}

	/**
	 * Turns a workflow from a package back into something we can save on the
	 * target instance. We drop anything the target owns — its id, where it
	 * lives, timestamps — so the caller can set those fresh.
	 */
	deserialize(wire: SerializedWorkflow): WorkflowPackageContent {
		const parsed = serializedWorkflowSchema.parse(wire);

		return {
			name: parsed.name,
			// An absent key means the source has no description, so the import clears it.
			description: parsed.description ?? null,
			nodes: parsed.nodes as INode[],
			connections: parsed.connections as IConnections,
			nodeGroups: parsed.nodeGroups ?? [],
			isArchived: parsed.isArchived,
			...(parsed.settings !== undefined ? { settings: parsed.settings } : {}),
		};
	}
}
