// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import { EventService, TelemetryProxy } from '@n8n/backend-services';
// EOF Experiment cleanup
import type { AgentActor, AgentIntegrationConfig, AgentJsonConfig } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import isEqual from 'lodash/isEqual';
import { InstanceSettings } from 'n8n-core';

import { buildVectorStoreFingerprints } from './agent-knowledge-telemetry';
import {
	buildUnpinnedDraftSkillPinState,
	type AgentDraftSkillPinState,
} from './agent-skill-version-telemetry.service';
import { buildAgentCapabilityTelemetryProperties } from './agent-telemetry';
import { builderTelemetrySessionProperties } from './builder/builder-telemetry-session';
import type { Agent } from './entities/agent.entity';
import { toAgentDocument, type AgentSkillRefs } from './json-config/agent-document';

export type { AgentActor } from '@n8n/api-types';

/** Context passed to canonical mutating sidecar services. */
export type AgentMutationTelemetryContext = {
	user: User;
	modifiedBy: AgentActor;
	/** Push connection of the tab that made the change; excluded from the `agentUpdated` broadcast. */
	pushRef?: string;
};

export type AgentConfigPart =
	| 'instructions'
	| 'model'
	| 'credential'
	| 'memory'
	| 'name'
	| 'description'
	| 'config'
	| 'tools'
	| 'providerTools'
	| 'skills'
	| 'tasks'
	| 'triggers'
	| 'subAgents'
	| 'mcpServers'
	| 'vectorStores';

export type AgentConfigSetting = NonNullable<
	InferTelemetryProps<typeof TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT>['changed_settings']
>[number];

/** Declaration order of the telemetry enum, so payloads are stable. */
const CONFIG_PARTS = [
	'instructions',
	'model',
	'credential',
	'memory',
	'name',
	'description',
	'config',
	'tools',
	'providerTools',
	'skills',
	'tasks',
	'triggers',
	'subAgents',
	'mcpServers',
	'vectorStores',
] as const satisfies readonly AgentConfigPart[];

/**
 * Which parts a config write actually changed. `triggers` is derived from the
 * integrations instead of the schema because `decomposeJsonConfig` splits
 * integrations out of the schema before it is persisted. `personalisation` is
 * deliberately absent: it is cosmetic. Sidecar body flags cover tool/skill/task
 * bodies that live outside the schema refs.
 */
export function diffAgentConfigParts(
	previousSchema: AgentJsonConfig | null,
	nextSchema: AgentJsonConfig | null,
	previousIntegrations: AgentIntegrationConfig[],
	nextIntegrations: AgentIntegrationConfig[],
	sidecarChanges: AgentSidecarChanges = {},
): AgentConfigPart[] {
	return CONFIG_PARTS.filter((part) => {
		if (part === 'triggers') return !isEqual(previousIntegrations, nextIntegrations);
		if ((part === 'tools' || part === 'skills' || part === 'tasks') && sidecarChanges[part]) {
			return true;
		}
		return !isEqual(previousSchema?.[part], nextSchema?.[part]);
	});
}

const CONFIG_SETTINGS: Array<{
	name: AgentConfigSetting;
	select: (config: AgentJsonConfig | null) => unknown;
}> = [
	{
		name: 'monthly_budget',
		select: (config) => config?.config?.guardrails?.budget?.monthlyBudgetUsd,
	},
	{
		name: 'budget_alert',
		select: (config) => config?.config?.guardrails?.budget?.alertThresholdPercent,
	},
	{
		name: 'session_cost_cap',
		select: (config) => config?.config?.guardrails?.budget?.sessionCostCapUsd,
	},
	{
		name: 'custom_model_routing',
		select: (config) => [
			config?.subAgents?.modelsByDifficulty?.low?.model,
			config?.subAgents?.modelsByDifficulty?.medium?.model,
			config?.subAgents?.modelsByDifficulty?.high?.model,
		],
	},
	{
		name: 'memory_model',
		select: (config) => {
			const episodicMemory = config?.memory?.episodicMemory;
			return [
				config?.memory?.observationalMemory?.observerModel?.model,
				config?.memory?.observationalMemory?.reflectorModel?.model,
				episodicMemory?.enabled ? episodicMemory.reflectorModel?.model : undefined,
			];
		},
	},
	{
		name: 'cache_duration',
		select: (config) => config?.config?.promptCaching?.anthropic?.ttl,
	},
	{
		name: 'tool_concurrency',
		select: (config) => config?.config?.toolCallConcurrency,
	},
	{
		name: 'max_iterations',
		select: (config) => config?.config?.maxIterations,
	},
];

export function diffAgentConfigSettings(
	previous: AgentJsonConfig | null,
	next: AgentJsonConfig | null,
): AgentConfigSetting[] {
	return CONFIG_SETTINGS.filter(({ select }) => !isEqual(select(previous), select(next))).map(
		({ name }) => name,
	);
}

export interface AgentModificationEvent {
	/** Post-save entity, so the reported profile is the one that landed. */
	agent: Agent;
	/** Post-save JSON document of the draft, with the skill refs. */
	config: AgentJsonConfig | null;
	projectId: string;
	user: User;
	by: AgentActor;
	changedParts: AgentConfigPart[];
	changedSettings?: AgentConfigSetting[];
	/** Aggregate draft skill pin counts. Resolved asynchronously when pinned refs exist. */
	draftSkillPinState?: AgentDraftSkillPinState;
}

export type AgentCreationEvent = Omit<AgentModificationEvent, 'changedParts' | 'changedSettings'>;

export type AgentSidecarChanges = Partial<Record<'tools' | 'skills' | 'tasks', boolean>>;

export function buildAgentMutationEvent<AgentType extends Agent>(
	agent: AgentType,
	skillRefs: AgentSkillRefs,
	projectId: string,
	context: AgentMutationTelemetryContext,
	changedParts: AgentConfigPart[],
	draftSkillPinState?: AgentDraftSkillPinState,
): AgentModificationEvent & { agent: AgentType } {
	const config = agent.schema ? toAgentDocument(agent.schema, skillRefs) : null;
	return {
		agent,
		config,
		projectId,
		user: context.user,
		by: context.modifiedBy,
		changedParts,
		...(draftSkillPinState ? { draftSkillPinState } : {}),
	};
}

function modificationProperties({
	agent,
	config,
	projectId,
	user,
	changedParts,
	draftSkillPinState,
}: AgentModificationEvent) {
	const skillPinState = draftSkillPinState ?? buildUnpinnedDraftSkillPinState(config?.skills);
	return {
		agent_id: agent.id,
		project_id: projectId,
		user_id: user.id,
		changed_parts: changedParts,
		...buildAgentCapabilityTelemetryProperties(config, agent.integrations),
		...skillPinState,
		has_published_version: Boolean(agent.activeVersionId),
	} as const;
}

/** Reports committed Agent creations and subsequent configuration changes. */
@Service()
export class AgentModificationTelemetryService {
	constructor(
		private readonly telemetry: TelemetryProxy,
		private readonly instanceSettings: InstanceSettings,
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		private readonly eventService: EventService,
		// EOF Experiment cleanup
	) {}

	record(event: AgentModificationEvent): void {
		if (event.changedParts.length === 0) return;
		try {
			const { by } = event;
			const properties = {
				...modificationProperties(event),
				...this.vectorStoreFingerprints(event),
			};
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			this.recordAssistantActivity(event, properties.capability_count, event.changedParts);
			// EOF Experiment cleanup

			if (by === 'user') {
				this.telemetry.track(TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT, {
					...properties,
					changed_settings: event.changedSettings ?? [],
					event_version: '2',
				});
				return;
			}

			if (by === 'builder') {
				this.telemetry.track(TELEMETRY_EVENT.AGENTS.BUILDER_MODIFIED_AGENT, {
					...properties,
					...builderTelemetrySessionProperties(),
					event_version: '2',
				});
				return;
			}

			this.telemetry.track(TELEMETRY_EVENT.AGENTS.MCP_MODIFIED_AGENT, {
				...properties,
				event_version: '2',
			});
		} catch {
			// Telemetry must never fail a write that already succeeded.
		}
	}

	/** Make sure a failed fingerprint leaves out only the fingerprints, not the whole event. */
	private vectorStoreFingerprints(event: AgentModificationEvent): {
		vector_store_fingerprints?: string[];
	} {
		if (!event.changedParts.includes('vectorStores')) {
			return {};
		}

		try {
			return {
				vector_store_fingerprints: buildVectorStoreFingerprints(
					event.config?.vectorStores ?? [],
					this.instanceSettings.hmacSignatureSecret,
				),
			};
		} catch {
			return {};
		}
	}

	recordCreation(event: AgentCreationEvent): void {
		try {
			const changedParts = diffAgentConfigParts(
				null,
				event.config,
				[],
				event.agent.integrations ?? [],
			);
			const properties = modificationProperties({ ...event, changedParts });
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			this.recordAssistantActivity(event, properties.capability_count);
			// EOF Experiment cleanup
			this.trackCreation(event.by, properties);
		} catch {
			// Telemetry must never fail a write that already succeeded.
		}
	}

	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	private recordAssistantActivity(
		event: AgentCreationEvent,
		capabilityCount: number,
		changedParts?: AgentConfigPart[],
	): void {
		if (event.by !== 'builder') return;
		// Empty shells and cosmetic changes alone do not count as Assistant use.
		if (
			!event.config?.model?.trim() &&
			!event.config?.instructions?.trim() &&
			capabilityCount === 0 &&
			!changedParts?.some((part) => part !== 'name' && part !== 'description')
		) {
			return;
		}
		this.eventService.emit('experiment-assistant-change-saved', {
			userId: event.user.id,
			at: Date.now(),
		});
	}
	// EOF Experiment cleanup

	private trackCreation(
		by: AgentActor,
		properties: ReturnType<typeof modificationProperties>,
	): void {
		// Creation events use different versions. Keep each payload tied to its event.
		switch (by) {
			case 'user':
				this.telemetry.track(TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT, {
					...properties,
					event_version: '3',
				});
				return;
			case 'builder':
				this.telemetry.track(TELEMETRY_EVENT.AGENTS.BUILDER_CREATED_AGENT, {
					...properties,
					...builderTelemetrySessionProperties(),
					event_version: '3',
				});
				return;
			case 'mcp':
				this.telemetry.track(TELEMETRY_EVENT.AGENTS.MCP_CREATED_AGENT, {
					...properties,
					event_version: '2',
				});
				return;
		}
	}
}
