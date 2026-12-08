import { isCredentialAgentIntegration } from '@n8n/api-types';
import { Service } from '@n8n/di';
import type { z } from 'zod';

import type { Agent } from '@/modules/agents/entities/agent.entity';
import type { AgentDefinition } from '@/modules/agents/utils/agent-definition';

import {
	serializedAgentMetadataSchema,
	serializedAgentSchema,
	type SerializedAgent,
	type SerializedAgentMetadata,
} from '../../spec/serialized/agent.schema';
import { PackageExportBlockedError } from '../package-export.errors';
import { definePackageSerializationPayload } from '../package-serialization.types';

type AgentPackageKeyHandling = {
	id: 'copy';
	name: 'copy';
	schema: 'transform';
	integrations: 'transform';
	tools: 'transform';
	skills: 'exclude';
	// Agent tags are not part of packages yet; they travel with the internal
	// REST API only for now.
	tags: 'exclude';
	availableInMCP: 'copy';
	isArchived: 'copy';
	project: 'exclude';
	projectId: 'exclude';
	parentFolderId: 'exclude';
	approvalWorkflowId: 'exclude';
	approvalWorkflow: 'exclude';
	scope: 'exclude';
	createdAt: 'exclude';
	updatedAt: 'exclude';
	versionId: 'exclude';
	activeVersionId: 'exclude';
	activeVersion: 'exclude';
	revision: 'exclude';
	publicationRevision: 'exclude';
	setupCompletedAt: 'exclude';
	identityId: 'exclude';
	ownerUserId: 'exclude';
	identity: 'exclude';
	// Consent to share traces belongs to the instance owner, so an import starts with the instance default.
	collectTraces: 'exclude';
};

const serializePayload = definePackageSerializationPayload<
	Agent,
	z.input<typeof serializedAgentSchema>,
	AgentPackageKeyHandling
>();

type AgentMetadataKeyHandling = Record<
	Exclude<keyof AgentPackageKeyHandling, 'versionId' | 'activeVersionId' | 'ownerUserId'>,
	'exclude'
> & {
	versionId: 'copy';
	activeVersionId: 'transform';
	ownerUserId: 'transform';
};

const serializeMetadataPayload = definePackageSerializationPayload<
	Agent,
	SerializedAgentMetadata,
	AgentMetadataKeyHandling
>();

/**
 * Imported channels never use package credentials. Clearing the ID keeps channel credentials
 * out of the package requirements. The key stays because the integration schema requires it.
 */
function withoutChannelCredentials(integrations: Agent['integrations']): Agent['integrations'] {
	return integrations.map((integration) =>
		isCredentialAgentIntegration(integration) ? { ...integration, credentialId: '' } : integration,
	);
}

@Service()
export class AgentSerializer {
	serialize(
		agent: Pick<Agent, 'id' | 'name' | 'availableInMCP' | 'isArchived'>,
		definition: AgentDefinition,
		integrations: Agent['integrations'],
	): SerializedAgent {
		// Skills travel as their own package entries. An imported Agent follows the latest version.
		const config = definition.schema
			? {
					...definition.schema,
					integrations: withoutChannelCredentials(integrations),
					hitlConfigurations: definition.schema.hitlConfigurations?.map((interaction) =>
						interaction.method === 'channel' ? { ...interaction, credentialId: '' } : interaction,
					),
					...(definition.schema.skills
						? { skills: definition.schema.skills.map(({ type, id }) => ({ type, id })) }
						: {}),
				}
			: null;
		const content = serializedAgentSchema.parse(
			serializePayload({
				id: agent.id,
				name: agent.name,
				config,
				availableInMCP: agent.availableInMCP,
				...(agent.isArchived ? { isArchived: true } : {}),
				tools: this.referencedBodies(
					agent.id,
					'custom tool',
					config?.tools?.filter((tool) => tool.type === 'custom') ?? [],
					definition.tools,
				),
				tasks: this.referencedBodies(
					agent.id,
					'task',
					config?.tasks ?? [],
					Object.fromEntries(definition.tasks),
				),
			}),
		);

		// Tool JSON schemas and provider options can retain references after validation.
		return structuredClone(content);
	}

	serializeMetadata(
		source: Pick<Agent, 'versionId' | 'activeVersionId'>,
		ownerEmail?: string | null,
	): SerializedAgentMetadata {
		return serializedAgentMetadataSchema.parse(
			serializeMetadataPayload({
				versionId: source.versionId,
				publishedVersionId: source.activeVersionId,
				...(ownerEmail !== undefined ? { ownerEmail } : {}),
			}),
		);
	}

	private referencedBodies<T>(
		agentId: string,
		kind: string,
		references: Array<{ id: string }>,
		bodies: Record<string, T>,
	): Record<string, T> {
		return Object.fromEntries(
			references.map(({ id }) => {
				const body = Object.hasOwn(bodies, id) ? bodies[id] : undefined;
				if (body === undefined) {
					throw new PackageExportBlockedError(
						`Agent "${agentId}" references missing ${kind} "${id}". Export aborted.`,
					);
				}
				return [id, body];
			}),
		);
	}
}
