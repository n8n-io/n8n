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

/**
 * The stages a kind may be saved at. The scope is uniform: every kind runs
 * before and after, on tools and on the model, so this mirrors the backend
 * scope constants rather than special-casing any kind.
 */
export function guardrailAllowedStages(
	kind: AgentToolGuardrailKind,
	target: GuardrailTarget = 'tool',
): GuardrailStage[] {
	const scope =
		target === 'model' ? MODEL_GUARDRAIL_STAGE_SCOPE[kind] : TOOL_GUARDRAIL_STAGE_SCOPE[kind];
	return [...scope];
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
	{ id, name, kind }: { id: string; name?: string; kind: AgentToolGuardrailKind },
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

/**
 * One logical guardrail covering any combination of run events. The
 * discriminated-union shape of `AgentToolGuardrailConfig` (per kind) without
 * `stage`, plus the `events` the builder selected. Paired `guardrails.tools`
 * and `guardrails.main` entries that share `id` + `kind` collapse into one
 * `UnifiedGuardrail`; unpaired entries stay separate.
 */
export type UnifiedGuardrail = {
	[K in AgentToolGuardrailKind]: Omit<Extract<AgentToolGuardrailConfig, { kind: K }>, 'stage'> & {
		events: GuardrailRunEvent[];
	};
}[AgentToolGuardrailKind];

/** Whether the events include any tool-call stage. */
export function hasToolEvents(events: readonly GuardrailRunEvent[]): boolean {
	return events.includes('beforeTool') || events.includes('afterTool');
}

/** Whether the events include any model-call stage. */
export function hasModelEvents(events: readonly GuardrailRunEvent[]): boolean {
	return events.includes('before') || events.includes('after');
}

/** The events a persisted entry checks, derived from its (optional) `stage`. */
function eventsForEntry(
	kind: AgentToolGuardrailKind,
	target: GuardrailTarget,
	stage: StoredGuardrailStage | undefined,
): GuardrailRunEvent[] {
	return guardrailEventsForEntry(kind, target, stage);
}

/** The saved identity of a guardrail, used to find the entry an edit replaces. */
export type GuardrailIdentity = { id: string; kind: AgentToolGuardrailKind };

/**
 * Pair `guardrails.tools` and `guardrails.main` entries that share `id` +
 * `kind` into one `UnifiedGuardrail`; unpaired entries (including a degenerate
 * same-`id`/different-`kind` legacy pair) stay separate. Tool entries render
 * first (in `guardrails.tools` order), then leftover model entries.
 */
export function configuredGuardrails(config: AgentJsonConfig | null): UnifiedGuardrail[] {
	const tools = configuredToolGuardrails(config);
	const main = configuredModelGuardrails(config);

	const modelById = new Map<string, AgentModelGuardrailConfig>();
	for (const entry of main) {
		modelById.set(`${entry.id}:${entry.kind}`, entry);
	}

	const result: UnifiedGuardrail[] = [];
	for (const tool of tools) {
		const key = `${tool.id}:${tool.kind}`;
		const model = modelById.get(key);
		if (model) modelById.delete(key);
		const unified = unifyGuardrailPair(tool, model);
		if (unified) result.push(unified);
	}
	for (const model of modelById.values()) {
		const unified = unifyGuardrailPair(undefined, model);
		if (unified) result.push(unified);
	}
	return result;
}

/** The `stage` (or absent -> `both`) to persist for one side of a `UnifiedGuardrail`. */
function stageForSide(
	kind: AgentToolGuardrailKind,
	target: GuardrailTarget,
	events: readonly GuardrailRunEvent[],
): StoredGuardrailStage | undefined {
	const stages = GUARDRAIL_RUN_EVENTS.filter(
		(event) => event.target === target && events.includes(event.id),
	).map((event) => event.stage);
	return stageForCheckedEvents(kind, target, stages);
}

/** Split a `UnifiedGuardrail` back into the persisted tool and/or model entries. */
export function toPersistedEntries(guardrail: UnifiedGuardrail): {
	tool?: AgentToolGuardrailConfig;
	model?: AgentModelGuardrailConfig;
} {
	const { events, ...rest } = guardrail;
	const toolStage = stageForSide(guardrail.kind, 'tool', events);
	const modelStage = stageForSide(guardrail.kind, 'model', events);

	const tool: AgentToolGuardrailConfig | undefined = hasToolEvents(events)
		? ({ ...rest, ...(toolStage ? { stage: toolStage } : {}) } as AgentToolGuardrailConfig)
		: undefined;
	// The model schema is `.strict()` and has no `tools` field; strip it from the
	// tool-derived shape before casting to a model entry.
	const modelRest = { ...rest } as Partial<Record<string, unknown>>;
	delete modelRest.tools;
	const model: AgentModelGuardrailConfig | undefined = hasModelEvents(events)
		? ({
				...modelRest,
				...(modelStage ? { stage: modelStage } : {}),
			} as AgentModelGuardrailConfig)
		: undefined;
	return { tool, model };
}

/** Build one update payload carrying both `guardrails.tools` and `guardrails.main`. */
export function withGuardrails(
	config: AgentJsonConfig | null,
	guardrails: { tools?: AgentToolGuardrailConfig[]; main?: AgentModelGuardrailConfig[] },
): Partial<AgentJsonConfig> {
	return {
		config: {
			...config?.config,
			guardrails: {
				...config?.config?.guardrails,
				tools: guardrails.tools,
				main: guardrails.main,
			},
		},
	};
}

export function upsertGuardrail(
	config: AgentJsonConfig | null,
	next: UnifiedGuardrail,
	previous?: GuardrailIdentity,
): Partial<AgentJsonConfig> {
	return withGuardrails(
		config,
		applyGuardrailToLists(
			configuredToolGuardrails(config),
			configuredModelGuardrails(config),
			next,
			previous,
		),
	);
}

export function removeGuardrail(
	config: AgentJsonConfig | null,
	target: UnifiedGuardrail,
): Partial<AgentJsonConfig> {
	return withGuardrails(
		config,
		removeGuardrailFromLists(
			configuredToolGuardrails(config),
			configuredModelGuardrails(config),
			target,
		),
	);
}

/** Drop `stage` so a persisted entry can carry `events` instead. */
function withoutStage<T extends { stage?: StoredGuardrailStage }>(entry: T): Omit<T, 'stage'> {
	const { stage: _stage, ...rest } = entry;
	return rest;
}

/**
 * Merge a tool entry and the model entry that shares its id and kind into one
 * `UnifiedGuardrail`. Model fields win where both sides set the same field.
 * Either side may be absent.
 */
export function unifyGuardrailPair(
	tool: AgentToolGuardrailConfig | undefined,
	model: AgentModelGuardrailConfig | undefined,
): UnifiedGuardrail | null {
	if (!tool && !model) return null;
	const events: GuardrailRunEvent[] = [
		...(tool ? eventsForEntry(tool.kind, 'tool', tool.stage) : []),
		...(model ? eventsForEntry(model.kind, 'model', model.stage) : []),
	];
	return {
		...(tool ? withoutStage(tool) : {}),
		...(model ? withoutStage(model) : {}),
		events,
	} as UnifiedGuardrail;
}

/**
 * Upsert one `UnifiedGuardrail` into both lists. `previous` is the identity
 * the edit started from. A kind change keeps the id, so matching only the new
 * kind would append a second entry and the schema would reject the duplicate
 * id. Drop the original pair first.
 */
export function applyGuardrailToLists(
	tools: AgentToolGuardrailConfig[],
	main: AgentModelGuardrailConfig[],
	next: UnifiedGuardrail,
	previous?: GuardrailIdentity,
): { tools: AgentToolGuardrailConfig[]; main: AgentModelGuardrailConfig[] } {
	const replaced =
		previous && (previous.id !== next.id || previous.kind !== next.kind)
			? {
					tools: tools.filter((entry) => entry.id !== previous.id || entry.kind !== previous.kind),
					main: main.filter((entry) => entry.id !== previous.id || entry.kind !== previous.kind),
				}
			: { tools, main };
	const { tool: nextTool, model: nextModel } = toPersistedEntries(next);
	return {
		tools: upsertList(replaced.tools, nextTool, next.id, next.kind),
		main: upsertList(replaced.main, nextModel, next.id, next.kind),
	};
}

/** Drop the tool and/or model entry matching `target.id` + `target.kind`. */
export function removeGuardrailFromLists(
	tools: AgentToolGuardrailConfig[],
	main: AgentModelGuardrailConfig[],
	target: UnifiedGuardrail,
): { tools: AgentToolGuardrailConfig[]; main: AgentModelGuardrailConfig[] } {
	return {
		tools: tools.filter((entry) => entry.id !== target.id || entry.kind !== target.kind),
		main: main.filter((entry) => entry.id !== target.id || entry.kind !== target.kind),
	};
}

function upsertList<T extends AgentToolGuardrailConfig | AgentModelGuardrailConfig>(
	list: T[],
	entry: T | undefined,
	id: string,
	kind: AgentToolGuardrailKind,
): T[] {
	if (entry) {
		const idx = list.findIndex((existing) => existing.id === id && existing.kind === kind);
		if (idx >= 0) {
			const next = [...list];
			next[idx] = entry;
			return next;
		}
		return [...list, entry];
	}
	return list.filter((existing) => existing.id !== id || existing.kind !== kind);
}
