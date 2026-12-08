// ---------------------------------------------------------------------------
// Own-model resolver
//
// A seeded Agent runs on the model its user picked. The eval only has keys for
// some providers, so each model in the Agent's config takes the first route
// that works:
//   1. direct           — its own provider has a real key; run as-is
//   2. openrouter-same  — the same model through OpenRouter
//   3. comparable       — a model of the same tier from model-tiers.ts
//   4. skipped          — nothing maps; the run is skipped, not failed
// Only providers whose key is set count (`hasRealCredentialKey`). The restore
// binds each rewritten model to the case's credential of its provider type, so
// the resolver also says which credential types the case must declare.
// ---------------------------------------------------------------------------

import {
	AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES,
	agentModelSlots,
	getAgentModelProviderCredentialTypes,
	getProviderPrefix,
	isAgentModelProvider,
	mergeAgentConfigOverrides,
	splitModelId,
	unsetMemoryWorkerSlots,
	type AgentJsonConfig,
	type AgentModelProvider,
} from '@n8n/api-types';

import {
	CLAUDE_ON_HOST,
	COMPARABLE_MODEL_FAMILIES,
	FRONTIER_MODEL_TOKENS,
	OPENROUTER_HOST_PROVIDERS,
	OPENROUTER_VENDOR_ALIASES,
	OPENROUTER_VENDOR_BY_PROVIDER,
	NO_OPENROUTER_TWIN,
	OPENROUTER_MODEL_OVERRIDES,
	OPENROUTER_FREE_SUFFIX,
	OPENROUTER_UNPREFIXED_HOST_MODELS,
	SMALL_MODEL_TOKENS,
	type ModelTier,
} from './model-tiers';
import { hasRealCredentialKey } from './seeder';
import { z } from 'zod';
import { agentUnderTestIndex, isDirectAgentRun } from '../harness/agent-run-schema';
import type { TestCaseCredential, WorkflowTestCase } from '../types';

/** Ordered from most to least faithful to the user's own model. */
export const MODEL_RESOLUTION_KINDS = [
	'direct',
	'openrouter-same',
	'comparable',
	'skipped',
] as const;
export type ModelResolutionKind = (typeof MODEL_RESOLUTION_KINDS)[number];

const modelResolutionSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.enum(['direct', 'openrouter-same', 'comparable']),
		originalModel: z.string(),
		actualModel: z.string(),
		credentialType: z.string(),
	}),
	z.object({ kind: z.literal('skipped'), originalModel: z.string(), reason: z.string() }),
]);

export type ModelResolution = z.infer<typeof modelResolutionSchema>;

const slotModelResolutionSchema = modelResolutionSchema.and(
	z.object({
		slot: z.string(),
		/** Set on a memory worker left unset: the runtime runs it on the main model. */
		inheritsFrom: z.literal('model').optional(),
	}),
);
export type SlotModelResolution = z.infer<typeof slotModelResolutionSchema>;

export const MODEL_FALLBACK_TAG = 'model-fallback';

/** What the resolver did to one seeded Agent. Recorded on every run of it. */
export const agentModelResolutionSchema = z.object({
	/** The least faithful route any model in the config took. */
	modelResolution: z.enum(MODEL_RESOLUTION_KINDS),
	/** The main model before and after resolution. */
	originalModel: z.string().optional(),
	actualModel: z.string().optional(),
	slots: z.array(slotModelResolutionSchema),
	/** Config paths removed because they don't carry over to the new provider. */
	droppedOptions: z.array(z.string()),
	/** Credential types the case must declare so the restore can bind every model. */
	credentialTypes: z.array(z.string()),
	/** How episodic memory's embeddings (always OpenAI) will run. */
	embeddings: z.enum(['none', 'openai', 'no-embedding-key']),
	tags: z.array(z.string()),
	/** Why the run is skipped, not failed: no route for a model, or a run that
	 *  keeps episodic memory with no OpenAI key for its embeddings. */
	skip: z
		.object({ kind: z.enum(['no-model-mapping', 'no-embedding-key']), reason: z.string() })
		.optional(),
});

export type AgentModelResolution = z.infer<typeof agentModelResolutionSchema>;
type EmbeddingResolution = AgentModelResolution['embeddings'];

/** Model credential types with a real key in this process's env. */
export function availableModelCredentialTypes(): ReadonlySet<string> {
	const types = Object.values(AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES).flat();
	return new Set(types.filter((type) => hasRealCredentialKey(type)));
}

// ---------------------------------------------------------------------------
// One model
// ---------------------------------------------------------------------------

/** What else the resolver knows. `openRouterModels`: OpenRouter's model list
 *  (`openrouter/<id>`); when set, a twin it doesn't list counts as none. */
export interface ModelResolverOptions {
	openRouterModels?: ReadonlySet<string>;
}

export function resolveModel(
	model: string,
	available: ReadonlySet<string>,
	options: ModelResolverOptions = {},
): ModelResolution {
	return (
		claudeOnAnthropic(model, available) ??
		directRoute(model, available) ??
		openRouterRoute(model, available, options.openRouterModels) ??
		comparableModel(model, available)
	);
}

/** Claude reached through another host runs on Anthropic as the same model. */
function claudeOnAnthropic(model: string, available: ReadonlySet<string>) {
	const name = claudeName(model);
	if (!name || !available.has('anthropicApi')) return undefined;
	return route('direct', model, `anthropic/${name}`, 'anthropicApi');
}

function directRoute(model: string, available: ReadonlySet<string>) {
	if (isFreeVariant(model)) return undefined;
	const types = getAgentModelProviderCredentialTypes(getProviderPrefix(model));
	const type = firstAvailable(types, available);
	return type ? route('direct', model, model, type) : undefined;
}

function openRouterRoute(
	model: string,
	available: ReadonlySet<string>,
	openRouterModels?: ReadonlySet<string>,
) {
	const twin = available.has('openRouterApi') ? openRouterTwin(model) : undefined;
	if (!twin || (openRouterModels && !openRouterModels.has(twin))) return undefined;
	return route('openrouter-same', model, twin, 'openRouterApi');
}

function route(
	kind: Exclude<ModelResolutionKind, 'skipped'>,
	originalModel: string,
	actualModel: string,
	credentialType: string,
): ModelResolution {
	return { kind, originalModel, actualModel, credentialType };
}

/** Anthropic's own name for a Claude model, whichever host serves it. */
function claudeName(model: string): string | undefined {
	const { provider, model: name } = splitModelId(model);
	const pattern = isAgentModelProvider(provider) ? CLAUDE_ON_HOST[provider] : undefined;
	const captured = pattern?.exec(name)?.[1];
	return captured?.replace(/(\d)\.(\d)/g, '$1-$2');
}

function firstAvailable(types: readonly string[], available: ReadonlySet<string>) {
	return types.find((type) => available.has(type));
}

function comparableModel(model: string, available: ReadonlySet<string>): ModelResolution {
	const family = COMPARABLE_MODEL_FAMILIES.find((f) => available.has(f.credentialType));
	if (!family) {
		return {
			kind: 'skipped',
			originalModel: model,
			reason: `no model mapping for ${model}: no real key for its provider, OpenRouter, or a comparable model`,
		};
	}
	return {
		kind: 'comparable',
		originalModel: model,
		actualModel: family.models[modelTier(model)],
		credentialType: family.credentialType,
	};
}

/** The same model's OpenRouter id, or undefined when OpenRouter has no twin. */
function openRouterTwin(model: string): string | undefined {
	if (NO_OPENROUTER_TWIN.some((pattern) => pattern.test(model))) return undefined;
	const override = OPENROUTER_MODEL_OVERRIDES[model.toLowerCase()];
	if (override) return override;
	const claude = claudeName(model);
	if (claude && !model.startsWith('openrouter/')) return openRouterId('anthropic', claude);
	const { provider, model: name } = splitModelId(model);
	if (provider === 'openrouter') {
		return isFreeVariant(model) ? model.slice(0, -OPENROUTER_FREE_SUFFIX.length) : undefined;
	}
	if (!isAgentModelProvider(provider)) return undefined;
	const vendor = OPENROUTER_VENDOR_BY_PROVIDER[provider];
	if (vendor) return openRouterId(vendor, name);
	if (!OPENROUTER_HOST_PROVIDERS.has(provider)) return undefined;
	const hosted = splitModelId(name);
	if (hosted.provider === '') return unprefixedHostTwin(provider, name);
	return openRouterId(OPENROUTER_VENDOR_ALIASES[hosted.provider] ?? hosted.provider, hosted.model);
}

function unprefixedHostTwin(provider: AgentModelProvider, name: string): string | undefined {
	const own = OPENROUTER_UNPREFIXED_HOST_MODELS[provider];
	return own?.pattern.test(name) ? openRouterId(own.vendor, name) : undefined;
}

function isFreeVariant(model: string): boolean {
	return getProviderPrefix(model) === 'openrouter' && model.endsWith(OPENROUTER_FREE_SUFFIX);
}

function openRouterId(vendor: string, name: string): string {
	const id = `${vendor}/${vendor === 'anthropic' ? openRouterClaudeName(name) : name}`;
	return `openrouter/${id.toLowerCase()}`;
}

/** Anthropic ids use dashes and a date; OpenRouter uses a dotted version and no
 *  date, wherever the version sits: `claude-haiku-4-5-20251001` ->
 *  `claude-haiku-4.5`, `claude-3-5-sonnet-20241022` -> `claude-3.5-sonnet`. */
function openRouterClaudeName(name: string): string {
	return name
		.replace(/-\d{8}$/, '')
		.replace(/^(claude-\d)-(\d)-([a-z])/, '$1.$2-$3')
		.replace(/(\d)-(\d+)$/, '$1.$2');
}

function modelTier(model: string): ModelTier {
	const tokens = model.toLowerCase().split(/[^a-z0-9]+/);
	const size = (token: string) => (/^\d+b$/.test(token) ? Number.parseInt(token, 10) : undefined);
	if (tokens.some((t) => SMALL_MODEL_TOKENS.has(t) || (size(t) ?? Infinity) < 30)) return 'small';
	if (tokens.some((t) => FRONTIER_MODEL_TOKENS.has(t) || (size(t) ?? 0) >= 300)) return 'frontier';
	return 'mid';
}

// ---------------------------------------------------------------------------
// One Agent config
// ---------------------------------------------------------------------------

/** Rewrite every model in the config to the route the eval can run, and say
 *  what was changed. The input is not mutated. */
export function resolveAgentConfigModels(
	input: AgentJsonConfig,
	available: ReadonlySet<string>,
	options: ModelResolverOptions = {},
): { config: AgentJsonConfig; resolution: AgentModelResolution } {
	const config = structuredClone(input);
	const slots: SlotModelResolution[] = agentModelSlots(config).map(({ slot, target }) => {
		const resolved = resolveModel(target.model, available, options);
		if (resolved.kind !== 'skipped') target.model = resolved.actualModel;
		return { slot, ...resolved };
	});
	const main = slots.find((s) => s.slot === 'model');
	// An eval has no credential for a chat model node, so the model runs as a
	// built-in model on the route that the eval resolved.
	const droppedModelNode = config.modelNode === undefined ? [] : ['modelNode'];
	delete config.modelNode;
	const inherited = main ? inheritedWorkerSlots(config.memory, main) : [];
	const droppedOptions = [...droppedModelNode, ...(main ? dropProviderOptions(config, main) : [])];
	const embeddings = embeddingsOf(config, available);
	return { config, resolution: summarize([...slots, ...inherited], droppedOptions, embeddings) };
}

/** The runtime gives every memory worker left unset (and title generation) the
 *  Agent's own model and credential, so each follows the main model's route. */
function inheritedWorkerSlots(
	memory: AgentJsonConfig['memory'],
	main: SlotModelResolution,
): SlotModelResolution[] {
	return unsetMemoryWorkerSlots(memory).map((slot) => ({ ...main, slot, inheritsFrom: 'model' }));
}

function summarize(
	slots: SlotModelResolution[],
	droppedOptions: string[],
	embeddings: EmbeddingResolution,
): AgentModelResolution {
	const main = slots.find((s) => s.slot === 'model');
	const skipped = slots.find((s) => s.kind === 'skipped');
	return {
		modelResolution: leastFaithful(slots),
		...(main ? { originalModel: main.originalModel } : {}),
		...(main?.kind !== undefined && main.kind !== 'skipped'
			? { actualModel: main.actualModel }
			: {}),
		slots,
		droppedOptions,
		credentialTypes: credentialTypesFor(slots, embeddings),
		embeddings,
		tags: slots.some((s) => s.kind === 'comparable') ? [MODEL_FALLBACK_TAG] : [],
		...(skipped?.kind === 'skipped'
			? { skip: { kind: 'no-model-mapping' as const, reason: skipped.reason } }
			: {}),
	};
}

function leastFaithful(slots: SlotModelResolution[]): ModelResolutionKind {
	const rank = (kind: ModelResolutionKind) => MODEL_RESOLUTION_KINDS.indexOf(kind);
	return slots.reduce<ModelResolutionKind>(
		(worst, slot) => (rank(slot.kind) > rank(worst) ? slot.kind : worst),
		'direct',
	);
}

function credentialTypesFor(slots: SlotModelResolution[], embeddings: EmbeddingResolution) {
	const types = slots.flatMap((s) => (s.kind === 'skipped' ? [] : [s.credentialType]));
	if (embeddings === 'openai') types.push('openAiApi');
	return [...new Set(types)];
}

/** Episodic memory always embeds with OpenAI, whatever the Agent's model, and
 *  does not go through the resolver. */
function embeddingsOf(
	config: AgentJsonConfig,
	available: ReadonlySet<string>,
): EmbeddingResolution {
	if (!config.memory?.enabled || !config.memory.episodicMemory?.enabled) return 'none';
	return available.has('openAiApi') ? 'openai' : 'no-embedding-key';
}

/** Remove provider-specific options that don't carry over when the main model
 *  changes provider. Returns the dropped paths. */
function dropProviderOptions(config: AgentJsonConfig, main: SlotModelResolution): string[] {
	if (main.kind === 'skipped') return [];
	const provider = getProviderPrefix(main.actualModel);
	if (provider === getProviderPrefix(main.originalModel)) return [];
	return [...dropAnthropicPromptCaching(config, provider), ...dropProviderTools(config, provider)];
}

function dropAnthropicPromptCaching(config: AgentJsonConfig, provider: string): string[] {
	const caching = config.config?.promptCaching;
	if (provider === 'anthropic' || !caching?.anthropic) return [];
	delete caching.anthropic;
	return ['config.promptCaching.anthropic'];
}

/** `providerTools` keys are `<provider>.<tool>`; another provider's tools can't run. */
function dropProviderTools(config: AgentJsonConfig, provider: string): string[] {
	const tools = config.providerTools;
	if (!tools) return [];
	const dropped = Object.keys(tools).filter((key) => !key.startsWith(`${provider}.`));
	for (const key of dropped) delete tools[key];
	if (Object.keys(tools).length === 0) delete config.providerTools;
	return dropped.map((key) => `providerTools.${key}`);
}

/** One log line: the route, the main model before and after, and what was dropped. */
export function describeModelResolution(resolution: AgentModelResolution): string {
	if (resolution.skip) return `skipped: ${resolution.skip.reason}`;
	const models = `${resolution.originalModel ?? '(no model)'} -> ${resolution.actualModel ?? '(no model)'}`;
	const dropped = resolution.droppedOptions.length
		? ` (dropped: ${resolution.droppedOptions.join(', ')})`
		: '';
	return `${resolution.modelResolution} ${models}${dropped}`;
}

// ---------------------------------------------------------------------------
// One case
// ---------------------------------------------------------------------------

type ResolvableCase = Pick<WorkflowTestCase, 'seed' | 'credentials' | 'tags' | 'agentRun'>;

/** Resolve every seeded Agent of a case: rewrite its models, declare the
 *  credential types the restore needs to bind them, and tag fallback runs.
 *  `resolutions` is positional to `seed.agents`; empty when nothing was seeded. */
export function resolveCaseAgentModels<T extends ResolvableCase>(
	testCase: T,
	available: ReadonlySet<string>,
	options: ModelResolverOptions = {},
): { testCase: T; resolutions: AgentModelResolution[] } {
	const seed = testCase.seed;
	if (seed?.mode !== 'inline' || seed.agents.length === 0) return { testCase, resolutions: [] };
	const resolved = seed.agents.map((agent) => ({
		agent,
		...resolveAgentConfigModels(agent.config, available, options),
	}));
	const direct = isDirectAgentRun(testCase);
	const underTest = agentUnderTestIndex(testCase.agentRun, seed.agents);
	const overrides = testCase.agentRun?.configOverrides;
	const resolutions = resolved.map((r, index) => {
		// The overrides apply to the Agent under test only, so its memory is the merged one.
		const resolution =
			index === underTest && overrides
				? withEffectiveEmbeddings(
						r.resolution,
						mergeAgentConfigOverrides(r.config, overrides),
						available,
					)
				: r.resolution;
		return withEmbeddingSkip(resolution, direct);
	});
	const agents = resolved.map(({ agent, config }) => ({ ...agent, config }));
	return {
		testCase: {
			...testCase,
			seed: { ...seed, agents },
			credentials: withCredentialTypes(testCase.credentials, resolutions),
			tags: [...new Set([...testCase.tags, ...resolutions.flatMap((r) => r.tags)])],
		},
		resolutions,
	};
}

/** Seeded Agents run on their own model only when the case runs them directly
 *  (it has `agentRun`). A case the assistant builds keeps the
 *  credentials it declared: those are what the builder is graded against. */
export function resolveDirectRunAgentModels<T extends ResolvableCase>(
	testCase: T,
	available: ReadonlySet<string>,
	options: ModelResolverOptions = {},
): { testCase: T; resolutions: AgentModelResolution[] } {
	if (!isDirectAgentRun(testCase)) return { testCase, resolutions: [] };
	return resolveCaseAgentModels(testCase, available, options);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a config, as the run applies it, has episodic memory on. */
function hasEpisodicMemory(config: unknown): boolean {
	const memory = isRecord(config) ? config.memory : undefined;
	if (!isRecord(memory) || memory.enabled !== true) return false;
	return isRecord(memory.episodicMemory) && memory.episodicMemory.enabled === true;
}

/** The embeddings of the config the run uses: the resolved one with the case's
 *  overrides merged in. An override that turns episodic memory on needs the
 *  OpenAI credential declared, like a seeded one. */
function withEffectiveEmbeddings(
	resolution: AgentModelResolution,
	effective: unknown,
	available: ReadonlySet<string>,
): AgentModelResolution {
	const embeddings: EmbeddingResolution = !hasEpisodicMemory(effective)
		? 'none'
		: available.has('openAiApi')
			? 'openai'
			: 'no-embedding-key';
	if (embeddings === resolution.embeddings) return resolution;
	const needsOpenAi = embeddings === 'openai' && !resolution.credentialTypes.includes('openAiApi');
	const credentialTypes = needsOpenAi
		? [...resolution.credentialTypes, 'openAiApi']
		: resolution.credentialTypes;
	return { ...resolution, embeddings, credentialTypes };
}

/** A direct run uses the seeded memory (with its overrides), and episodic
 *  memory needs OpenAI for its embeddings; without the key it is skipped, not
 *  failed. An assistant build strips memory, so it needs none. */
function withEmbeddingSkip(
	resolution: AgentModelResolution,
	direct: boolean,
): AgentModelResolution {
	if (!direct || resolution.skip || resolution.embeddings !== 'no-embedding-key') {
		return resolution;
	}
	const reason = 'no embedding key: episodic memory embeds with OpenAI, and no OpenAI key is set';
	return { ...resolution, skip: { kind: 'no-embedding-key', reason } };
}

/** The restore binds a model or the embeddings only to the one credential of
 *  its type; with two it binds neither, and the run fails far from the cause. */
function assertAtMostOneDeclared(declared: TestCaseCredential[], type: string): void {
	const count = declared.filter((credential) => credential.type === type).length;
	if (count <= 1) return;
	throw new Error(
		`The case declares ${String(count)} ${type} credentials. The restore binds a model or embedding credential only when exactly one of its type is declared, so remove the extra one.`,
	);
}

/** Declare each credential type the resolved models need, and mark the one the
 *  restore binds (the first of its type) for the real model key. */
function withCredentialTypes(
	declared: TestCaseCredential[] | undefined,
	resolutions: AgentModelResolution[],
): TestCaseCredential[] {
	const needed = new Set(resolutions.flatMap((r) => r.credentialTypes));
	for (const type of needed) assertAtMostOneDeclared(declared ?? [], type);
	const credentials = (declared ?? []).map((credential, index, all) =>
		needed.has(credential.type) && all.findIndex((c) => c.type === credential.type) === index
			? { ...credential, realModelKey: true as const }
			: credential,
	);
	for (const type of needed) {
		if (!credentials.some((c) => c.type === type)) credentials.push({ type, realModelKey: true });
	}
	return credentials;
}
