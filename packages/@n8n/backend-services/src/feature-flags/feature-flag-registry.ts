import {
	AGENT_EVALS_FLAG,
	AGENT_SANDBOX_FILES_FLAG,
	CONFIG_EVALUATIONS_FLAG,
	CREDENTIAL_DESCRIPTIONS_FLAG,
	CUSTOM_MCP_SERVERS_FLAG,
	EVAL_COLLECTIONS_FLAG,
	GROUPS_WITH_MANY_BOUNDARIES_FLAG,
	GROUPS_WITH_TRIGGERS_FLAG,
	INSTANCE_AI_CLOUD_BROWSER_FLAG,
	INSTANCE_AI_NODE_USAGE_FLAG,
	KNOWLEDGE_COLLECTIONS_FLAG,
	SELF_HEALING_FLAG,
	WORKFLOWS_IN_SKILLS_FLAG,
} from '@n8n/api-types';
import { Service } from '@n8n/di';

import type { FeatureFlagDefinition, FlagValue } from './feature-flag-resolver.types';

const DEFAULT_FLAG_DEFINITIONS: ReadonlyArray<FeatureFlagDefinition> = [
	{ key: CREDENTIAL_DESCRIPTIONS_FLAG, defaultValue: true, scope: 'instance' },
	{ key: AGENT_SANDBOX_FILES_FLAG, defaultValue: false, scope: 'instance' },
	{ key: INSTANCE_AI_CLOUD_BROWSER_FLAG, defaultValue: false, scope: 'instance' },
	{ key: KNOWLEDGE_COLLECTIONS_FLAG, defaultValue: false, scope: 'instance' },
	{ key: SELF_HEALING_FLAG, defaultValue: false, scope: 'instance' },
	{ key: WORKFLOWS_IN_SKILLS_FLAG, defaultValue: false, scope: 'instance' },
	{ key: CUSTOM_MCP_SERVERS_FLAG, defaultValue: false, scope: 'instance' },
	{ key: EVAL_COLLECTIONS_FLAG, defaultValue: false, scope: 'user' },
	{ key: CONFIG_EVALUATIONS_FLAG, defaultValue: false, scope: 'user' },
	{ key: AGENT_EVALS_FLAG, defaultValue: false, scope: 'user' },
	{ key: INSTANCE_AI_NODE_USAGE_FLAG, defaultValue: false, scope: 'user' },
	{ key: GROUPS_WITH_TRIGGERS_FLAG, defaultValue: false, scope: 'user' },
	{ key: GROUPS_WITH_MANY_BOUNDARIES_FLAG, defaultValue: false, scope: 'user' },
];

@Service()
export class FeatureFlagRegistry {
	private readonly definitions = new Map<string, FeatureFlagDefinition>();

	constructor() {
		for (const def of DEFAULT_FLAG_DEFINITIONS) {
			this.definitions.set(def.key, def);
		}
	}

	register<T extends FlagValue>(definition: FeatureFlagDefinition<T>): void {
		this.definitions.set(definition.key, definition);
	}

	get(key: string): FeatureFlagDefinition | undefined {
		return this.definitions.get(key);
	}

	getAll(): ReadonlyArray<FeatureFlagDefinition> {
		return Array.from(this.definitions.values());
	}
}
