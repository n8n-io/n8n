import type {
	AgentModelGuardrailConfig,
	AgentToolGuardrailConfig,
	AgentToolGuardrailKind,
	AgentToolGuardrailToolRef,
	ToolGuardrailPiiEntity,
	ToolGuardrailResponse,
} from '@n8n/api-types';
import {
	MODEL_GUARDRAIL_STAGE_SCOPE,
	TOOL_GUARDRAIL_RESPONSES,
	TOOL_GUARDRAIL_STAGE_SCOPE,
} from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';

import type { AgentJsonConfig, AgentJsonToolRef } from '../types';

export const TOOL_GUARDRAIL_KINDS: readonly AgentToolGuardrailKind[] = [
	'keywords',
	'jailbreak',
	'nsfw',
	'pii',
	'secretKeys',
	'topicalAlignment',
	'urls',
	'workflow',
] as const;

export function guardrailKindLabelKey(kind: AgentToolGuardrailKind): BaseTextKey {
	return `agents.builder.guardrails.kind.${kind}` as BaseTextKey;
}

/** The kind's default response; the modal presets it and the runtime resolves an absent response the same way. */
export function guardrailDefaultResponse(kind: AgentToolGuardrailKind): ToolGuardrailResponse {
	return TOOL_GUARDRAIL_RESPONSES[kind].default;
}

/** Only the responses the kind allows, in the agreed order. */
export function guardrailAllowedResponses<K extends AgentToolGuardrailKind>(
	kind: K,
): Array<(typeof TOOL_GUARDRAIL_RESPONSES)[K]['allowed'][number]> {
	return [...TOOL_GUARDRAIL_RESPONSES[kind].allowed];
}

export function guardrailResponseLabelKey(response: ToolGuardrailResponse): BaseTextKey {
	return `agents.builder.guardrails.response.${response}` as BaseTextKey;
}

export type GuardrailStage = 'before' | 'after';

/** Where a guardrail runs: around a tool call (`tool`) or the model call (`model`). */
export type GuardrailTarget = 'tool' | 'model';

/**
 * One checkbox in "Where it runs". Model events and tool events can both be
 * checked; each side is still stored as its own guardrail.
 */
export type GuardrailRunEvent = 'before' | 'after' | 'beforeTool' | 'afterTool';

export const GUARDRAIL_RUN_EVENTS: ReadonlyArray<{
	id: GuardrailRunEvent;
	target: GuardrailTarget;
	stage: GuardrailStage;
	labelKey: BaseTextKey;
}> = [
	{
		id: 'before',
		target: 'model',
		stage: 'before',
		labelKey: 'agents.builder.guardrails.events.userMessage',
	},
	{
		id: 'after',
		target: 'model',
		stage: 'after',
		labelKey: 'agents.builder.guardrails.events.modelResponse',
	},
	{
		id: 'beforeTool',
		target: 'tool',
		stage: 'before',
		labelKey: 'agents.builder.guardrails.events.toolCall',
	},
	{
		id: 'afterTool',
		target: 'tool',
		stage: 'after',
		labelKey: 'agents.builder.guardrails.events.toolResult',
	},
];

/** A saved `stage`. `both` is the pair, used when the kind's default is not the pair. */
export type StoredGuardrailStage = GuardrailStage | 'both';

/** The events a saved entry checks. An absent stage is the kind's default scope. */
export function guardrailEventsForEntry(
	kind: AgentToolGuardrailKind,
	target: GuardrailTarget,
	stage: StoredGuardrailStage | undefined,
): GuardrailRunEvent[] {
	const stages =
		stage === undefined
			? guardrailDefaultStages(kind, target)
			: stage === 'both'
				? (['before', 'after'] as const)
				: [stage];
	const allowed = guardrailAllowedStages(kind, target);
	return GUARDRAIL_RUN_EVENTS.filter(
		(event) =>
			event.target === target && stages.includes(event.stage) && allowed.includes(event.stage),
	).map((event) => event.id);
}

/** Create mode starts as a tool guardrail on the kind's default stages. */
export function guardrailDefaultToolEvents(kind: AgentToolGuardrailKind): GuardrailRunEvent[] {
	return guardrailEventsForEntry(kind, 'tool', undefined);
}

/**
 * A new guardrail checks both model events and the kind's default tool events.
 * A single-stage tool kind stays on that one stage, so the save omits `stage`.
 */
export function guardrailCreateEvents(kind: AgentToolGuardrailKind): GuardrailRunEvent[] {
	return [
		...guardrailEventsForEntry(kind, 'model', undefined),
		...guardrailEventsForEntry(kind, 'tool', undefined),
	];
}

/**
 * A tool kind whose default scope is one stage cannot store both tool stages,
 * except workflow, which stores the pair as `stage: 'both'`.
 * Checking one of those boxes clears the other.
 */
export function guardrailToolEventsAreExclusive(kind: AgentToolGuardrailKind): boolean {
	if (kind === 'workflow') return false;
	const defaults = guardrailDefaultStages(kind, 'tool');
	return !(defaults.includes('before') && defaults.includes('after'));
}

/**
 * The `stage` to write for one side. The kind's default scope writes nothing,
 * so a later change of that preset still reaches this guardrail. One checked
 * stage writes that stage. Both stages write `both` when that is not the default.
 */
export function stageForCheckedEvents(
	kind: AgentToolGuardrailKind,
	target: GuardrailTarget,
	stages: readonly GuardrailStage[],
): StoredGuardrailStage | undefined {
	const defaults = guardrailDefaultStages(kind, target);
	const matchesDefault =
		stages.length === defaults.length && defaults.every((stage) => stages.includes(stage));
	if (matchesDefault) return undefined;
	if (stages.length === 1) return stages[0];
	if (stages.length > 1) return 'both';
	return undefined;
}

/** What one modal save writes. A missing side leaves that list unchanged, except an edit that cleared its own side. */
export type GuardrailSavePayload = {
	tool?: AgentToolGuardrailConfig;
	model?: AgentModelGuardrailConfig;
};

/**
 * The stages a kind may be saved at. Wider than the default scope: a kind
 * whose preset is one stage can still be saved at the other stage.
 */
export function guardrailAllowedStages(
	_kind: AgentToolGuardrailKind,
	_target: GuardrailTarget = 'tool',
): GuardrailStage[] {
	return ['before', 'after'];
}

/** The stages a kind runs at when `stage` is absent. */
export function guardrailDefaultStages(
	kind: AgentToolGuardrailKind,
	target: GuardrailTarget = 'tool',
): readonly GuardrailStage[] {
	return target === 'model' ? MODEL_GUARDRAIL_STAGE_SCOPE[kind] : TOOL_GUARDRAIL_STAGE_SCOPE[kind];
}

function guardrailStageLabelKey(
	stages: readonly GuardrailStage[],
	target: GuardrailTarget = 'tool',
): BaseTextKey {
	const suffix = stages.length > 1 ? 'both' : stages[0];
	return `agents.builder.guardrails.stage${target === 'model' ? '.model' : ''}.${suffix}` as BaseTextKey;
}

/**
 * The stage choices for a kind. `default` stands for an absent `stage`, so it
 * comes first. Every other allowed single stage follows, unless it equals the
 * default.
 */
export function guardrailStageOptions(
	kind: AgentToolGuardrailKind,
	target: GuardrailTarget = 'tool',
): Array<{ value: 'default' | GuardrailStage; labelKey: BaseTextKey }> {
	const defaults = guardrailDefaultStages(kind, target);
	const options: Array<{ value: 'default' | GuardrailStage; labelKey: BaseTextKey }> = [
		{ value: 'default', labelKey: guardrailStageLabelKey(defaults, target) },
	];
	for (const stage of guardrailAllowedStages(kind, target)) {
		if (defaults.length === 1 && defaults[0] === stage) continue;
		options.push({ value: stage, labelKey: guardrailStageLabelKey([stage], target) });
	}
	return options;
}
export function guardrailDisplayName(
	{ id, name, kind }: AgentToolGuardrailConfig,
	i18n: { baseText: (key: BaseTextKey) => string },
): string {
	const customName = name?.trim();
	return customName && customName !== id ? customName : i18n.baseText(guardrailKindLabelKey(kind));
}

/** The i18n key holding a PII entity's display label. */
export function piiEntityLabelKey(entity: ToolGuardrailPiiEntity): BaseTextKey {
	return `agents.builder.guardrails.pii.entity.${entity}` as BaseTextKey;
}

/**
 * Slug of the name that passes the schema's `[A-Za-z0-9_-]` id check. An empty
 * name falls back to the kind plus a random suffix. A slug already used by a
 * guardrail picks up a counter, so two names that normalize the same way cannot
 * produce a duplicate id.
 */
export function slugifyGuardrailId(
	name: string,
	kind: AgentToolGuardrailKind,
	reservedIds: Iterable<string> = [],
): string {
	const taken = new Set(reservedIds);
	const slug = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '_')
		.replace(/_{2,}/g, '_')
		.replace(/^_+|_+$/g, '');
	const base = slug || `${kind}_${Math.random().toString(36).slice(2, 8)}`;
	if (!taken.has(base)) return base;
	for (let counter = 2; ; counter++) {
		const candidate = `${base}-${counter}`;
		if (!taken.has(candidate)) return candidate;
	}
}

export function configuredToolGuardrails(
	config: AgentJsonConfig | null,
): AgentToolGuardrailConfig[] {
	return config?.config?.guardrails?.tools ?? [];
}

export function configuredModelGuardrails(
	config: AgentJsonConfig | null,
): AgentModelGuardrailConfig[] {
	return config?.config?.guardrails?.main ?? [];
}

/** Builds the update payload for the guardrails list; `onConfigFieldUpdate` shallow-assigns top-level keys. */
export function withToolGuardrails(
	config: AgentJsonConfig | null,
	tools: AgentToolGuardrailConfig[] | undefined,
): Partial<AgentJsonConfig> {
	return {
		config: {
			...config?.config,
			guardrails: {
				...config?.config?.guardrails,
				tools,
			},
		},
	};
}

/** Builds the update payload for the model guardrails list (`guardrails.main`). */
export function withModelGuardrails(
	config: AgentJsonConfig | null,
	main: AgentModelGuardrailConfig[] | undefined,
): Partial<AgentJsonConfig> {
	return {
		config: {
			...config?.config,
			guardrails: {
				...config?.config?.guardrails,
				main,
			},
		},
	};
}

/** Node refs match by tool name, workflow refs by the stable workflow id — the keys the runtime registry resolves. */
export function guardrailRefMatchesTool(
	ref: AgentToolGuardrailToolRef,
	tool: AgentJsonToolRef,
): boolean {
	if (ref.type === 'node') return tool.type === 'node' && ref.name === tool.name;
	return (
		tool.type === 'workflow' && tool.workflowId !== undefined && ref.workflowId === tool.workflowId
	);
}

/** Whether a guardrail names this tool in its `tools` list. Wildcards (no list) never match. */
export function guardrailNamesTool(
	guardrail: AgentToolGuardrailConfig,
	tool: AgentJsonToolRef,
): boolean {
	return (guardrail.tools ?? []).some((ref) => guardrailRefMatchesTool(ref, tool));
}
