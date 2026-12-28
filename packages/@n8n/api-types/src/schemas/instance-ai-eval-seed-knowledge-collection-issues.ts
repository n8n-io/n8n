import {
	INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES,
	utf8ByteLength,
	type InstanceAiEvalSeedAgent,
	type InstanceAiEvalSeedKnowledgeCollection,
} from './instance-ai.schema';

/** Cross-field rules of the seed collections: unique names, links to seed agents
 *  only, no agent linked twice, and the total size of all seeded knowledge files
 *  (agent files and collection files together). Empty when the seed is valid. */
export function findSeedKnowledgeCollectionIssues(seed: {
	agents?: Array<Pick<InstanceAiEvalSeedAgent, 'id' | 'knowledgeFiles'>>;
	knowledgeCollections?: InstanceAiEvalSeedKnowledgeCollection[];
}): string[] {
	const collections = seed.knowledgeCollections ?? [];
	const agents = seed.agents ?? [];
	const agentIds = new Set(agents.map((agent) => agent.id));
	const issues: string[] = [];
	const names = new Set<string>();

	for (const collection of collections) {
		const { name } = collection;

		if (names.has(name)) {
			issues.push(
				`Duplicate seed knowledge collection name "${name}"; a project names its collections uniquely`,
			);
		}
		names.add(name);

		const agentsLinkedToCollection = new Set<string>();
		for (const agentId of collection.agentIds) {
			if (!agentIds.has(agentId)) {
				issues.push(
					`Seed knowledge collection "${name}" names agent "${agentId}", which is not included in the seed`,
				);
			}

			if (agentsLinkedToCollection.has(agentId)) {
				issues.push(`Seed knowledge collection "${name}" names agent "${agentId}" more than once`);
			}

			agentsLinkedToCollection.add(agentId);
		}
	}

	const totalFileBytes = [
		...agents.flatMap((agent) => agent.knowledgeFiles ?? []),
		...collections.flatMap((collection) => collection.files),
	].reduce((sum, file) => sum + utf8ByteLength(file.content), 0);

	if (totalFileBytes > INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES) {
		const filesTotalKB = Math.ceil(totalFileBytes / 1024);
		const maxInstanceKB = INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES / 1024;
		issues.push(
			`Seed knowledge files total ${filesTotalKB} KB, above the ${maxInstanceKB} KB limit across agents and collections`,
		);
	}
	return issues;
}
