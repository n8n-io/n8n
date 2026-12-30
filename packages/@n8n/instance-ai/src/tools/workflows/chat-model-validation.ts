import type {
	DeprecatedModelInfo,
	ModelInfo,
	ProviderCatalog,
	ProviderInfo,
} from '@n8n/agents/catalog';
import { getCachedCatalog } from '@n8n/agents/catalog';
import {
	classifyChatModelFailure,
	type ChatModelFailureKind,
} from '@n8n/ai-utilities/model-discovery';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import type { NodeJSON } from '@n8n/workflow-sdk';
import { getChildNodes, NodeConnectionTypes, type IConnections } from 'n8n-workflow';

import { N8N_CONNECT_DISPLAY_NAME, isAiGatewayManagedCredential } from './credential-utils';
import type { ValidationWarning } from './workflow-validation-warnings';
import type { InstanceAiContext } from '../../types';
import { isChatModelNode, resolveChatModelCatalogEntry } from '../nodes/preferred-chat-model';

export { isChatModelNode };

/** Re-exported so workflow-side callers keep a single import site. */
export { classifyChatModelFailure, type ChatModelFailureKind };

const CATALOG_FETCH_TIMEOUT_MS = 5000;
const MAX_REPLACEMENT_SUGGESTIONS = 3;

/** Google's models API / Gemini nodes store ids as `models/<id>`. */
const GOOGLE_MODEL_ID_PREFIX = 'models/';

/** Dated snapshot suffixes: Anthropic `-20251001`, OpenAI `-2024-08-06`. */
const SNAPSHOT_SUFFIX = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

/** Versionless alias of a dated snapshot id (`claude-haiku-4-5-20251001` → `claude-haiku-4-5`). */
export function stripSnapshotSuffix(id: string): string {
	return id.replace(SNAPSHOT_SUFFIX, '');
}

/**
 * Normalize a chat-model node parameter value to the id shape used by
 * models.dev and most provider `/models` endpoints.
 */
export function normalizeChatModelId(raw: string): string {
	const withoutGooglePrefix = raw.startsWith(GOOGLE_MODEL_ID_PREFIX)
		? raw.slice(GOOGLE_MODEL_ID_PREFIX.length)
		: raw;
	return stripSnapshotSuffix(withoutGooglePrefix);
}

export function extractResourceLocatorValue(value: unknown): string | undefined {
	if (typeof value === 'string' && value !== '') return value;
	if (typeof value !== 'object' || value === null || !('__rl' in value)) return undefined;
	const locatorValue: unknown = Reflect.get(value, 'value');
	return typeof locatorValue === 'string' && locatorValue !== '' ? locatorValue : undefined;
}

/** Chat-model nodes disagree on the parameter name: OpenAI/Anthropic use
 *  `model` (often an RLC), Gemini/Vertex use `modelName` (plain string). */
export const CHAT_MODEL_ID_PARAMETER_KEYS = ['model', 'modelName', 'modelId'] as const;

export function extractChatModelParameter(
	parameters: Record<string, unknown>,
): { key: (typeof CHAT_MODEL_ID_PARAMETER_KEYS)[number]; modelId: string } | undefined {
	for (const key of CHAT_MODEL_ID_PARAMETER_KEYS) {
		const modelId = extractResourceLocatorValue(parameters[key]);
		if (modelId) return { key, modelId };
	}
	return undefined;
}

function compareByReleaseDateDesc(a: ModelInfo, b: ModelInfo): number {
	const timeA = a.releaseDate ? Date.parse(a.releaseDate) || null : null;
	const timeB = b.releaseDate ? Date.parse(b.releaseDate) || null : null;
	if (timeA !== null && timeB !== null && timeA !== timeB) return timeB - timeA;
	if (timeA !== null && timeB === null) return -1;
	if (timeA === null && timeB !== null) return 1;
	return a.id.localeCompare(b.id);
}

function formatReplacementGuidance(suggestions: string[]): string {
	if (suggestions.length === 0) {
		return 'Run get_node_parameter_options through call_tool on the chat-model node with its connected credential to list allowed models.';
	}
	return (
		`Prefer one of: ${suggestions.map((id) => `"${id}"`).join(', ')}. ` +
		'Confirm by running get_node_parameter_options through call_tool against the connected credential before repairing.'
	);
}

export function buildChatModelFailureGuidance(
	kind: ChatModelFailureKind,
	errorMessage: string,
	replacementSuggestions: string[] = [],
	aiCreditsAvailable = false,
): string {
	const base =
		'Verification failed because of a chat-model configuration problem, not workflow logic. ' +
		'Do not guess another model ID — pick a replacement from a verified source.';
	const replacements = formatReplacementGuidance(replacementSuggestions);

	switch (kind) {
		case 'unsupported_parameter':
			return (
				base +
				' Remove or adjust the parameter the provider rejected (often temperature, top_p, or max_tokens on models that disallow sampling). ' +
				replacements +
				' Original error: ' +
				errorMessage
			);
		case 'capability_mismatch':
			return (
				base +
				' The chosen model cannot perform this node operation (for example image generation, computer use, or Responses API-only models). ' +
				replacements +
				(aiCreditsAvailable
					? ' Or switch to Gateway credits (no API key required) when the task fits a covered model.'
					: '') +
				' Original error: ' +
				errorMessage
			);
		case 'invalid_model':
			return (
				base +
				' ' +
				replacements +
				(aiCreditsAvailable
					? " If the user's own key cannot reach any working model, switch the node to Gateway credits (no API key required) instead of another guessed ID."
					: " If the user's own key cannot reach any working model, ask the user for a provider or key that works instead of another guessed ID.") +
				' Original error: ' +
				errorMessage
			);
	}
}

async function loadCatalogWithTimeout(
	fetch: InstanceAiContext['modelFetch'],
): Promise<ProviderCatalog | undefined> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			getCachedCatalog({ fetch }),
			new Promise<undefined>((resolve) => {
				timer = setTimeout(() => resolve(undefined), CATALOG_FETCH_TIMEOUT_MS);
			}),
		]);
	} catch {
		return undefined;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function lookupCatalogModel(
	provider: ProviderInfo | undefined,
	modelId: string,
): ModelInfo | undefined {
	if (!provider) return undefined;
	const normalized = normalizeChatModelId(modelId);
	const stripped = stripSnapshotSuffix(modelId);
	return (
		provider.models[modelId] ??
		provider.models[normalized] ??
		provider.models[stripped] ??
		Object.values(provider.models).find(
			(model) =>
				model.id === modelId ||
				model.id === normalized ||
				normalizeChatModelId(model.id) === normalized,
		)
	);
}

/** A chat-model problem on one parameter. `informational` never blocks a save. */
export interface ChatModelFinding {
	parameterPath: string;
	message: string;
	severity: 'error' | 'informational';
}

/** Candidate catalog keys for a node value: as stored, normalized, and without a snapshot suffix. */
function catalogIdCandidates(modelId: string): string[] {
	return [modelId, normalizeChatModelId(modelId), stripSnapshotSuffix(modelId)];
}

function isDeprecatedModelId(provider: ProviderInfo | undefined, modelId: string): boolean {
	const deprecated = new Set(provider?.deprecatedModelIds ?? []);
	return catalogIdCandidates(modelId).some((id) => deprecated.has(id));
}

function lookupDeprecatedModel(
	provider: ProviderInfo | undefined,
	modelId: string,
): DeprecatedModelInfo | undefined {
	const deprecatedModels = provider?.deprecatedModels ?? {};
	return catalogIdCandidates(modelId)
		.map((id) => deprecatedModels[id])
		.find((info) => info !== undefined);
}

/**
 * Active catalog models of the same family as `modelId`, newest first, and
 * tool-capable models when the family has them. Never
 * suggests models of another family: the newest models of a provider are often
 * special-purpose variants.
 */
function suggestSameFamilyModels(provider: ProviderInfo | undefined, modelId: string): string[] {
	const family =
		lookupCatalogModel(provider, modelId)?.family ??
		lookupDeprecatedModel(provider, modelId)?.family;
	if (!provider || !family) return [];
	const current = new Set(catalogIdCandidates(modelId));
	const sameFamily = Object.values(provider.models).filter(
		(model) => model.family === family && !current.has(model.id),
	);
	// Prefer models that can call tools, because agents need them.
	const toolCapable = sameFamily.filter((model) => model.toolCall);
	return (toolCapable.length > 0 ? toolCapable : sameFamily)
		.sort(compareByReleaseDateDesc)
		.slice(0, MAX_REPLACEMENT_SUGGESTIONS)
		.map((model) => model.id);
}

function deprecatedModelFinding(
	parameterPath: string,
	modelId: string,
	provider: ProviderInfo | undefined,
): ChatModelFinding {
	const newer = suggestSameFamilyModels(provider, modelId);
	const newerText =
		newer.length > 0 ? ` Newer models: ${newer.map((id) => `"${id}"`).join(', ')}.` : '';
	return {
		parameterPath,
		severity: 'informational',
		message:
			`"${modelId}" is marked deprecated in the models.dev catalog. ` +
			'The provider can still serve it, and the save is not blocked. ' +
			`Keep it unless the user asks for a different model.${newerText}`,
	};
}

/** A custom base URL points the node at another provider, so the catalog does not apply. */
function hasCustomBaseUrl(parameters: Record<string, unknown>): boolean {
	const options = parameters.options;
	return isRecord(options) && typeof options.baseURL === 'string' && options.baseURL.trim() !== '';
}

/** What the catalog reports about the sampling support of a model, active or deprecated. */
type CatalogSamplingTraits = Pick<DeprecatedModelInfo, 'reasoning' | 'temperature'>;

function lookupSamplingTraits(
	provider: ProviderInfo | undefined,
	modelId: string,
): CatalogSamplingTraits | undefined {
	return lookupCatalogModel(provider, modelId) ?? lookupDeprecatedModel(provider, modelId);
}

function hasReasoningEffort(options: Record<string, unknown>): boolean {
	const effort = options.reasoningEffort;
	return typeof effort === 'string' && effort !== '' && effort !== 'none';
}

/**
 * models.dev reports `temperature: true` for reasoning models that accept it
 * only with reasoning effort "none". Any other effort makes the provider
 * reject temperature.
 */
function temperatureFindings(
	provider: ProviderInfo | undefined,
	modelId: string,
	parameters: Record<string, unknown>,
): ChatModelFinding[] {
	const options = isRecord(parameters.options) ? parameters.options : {};
	if (typeof options.temperature !== 'number') return [];
	const traits = lookupSamplingTraits(provider, modelId);
	if (traits?.temperature === false) {
		return [
			{
				parameterPath: 'options.temperature',
				severity: 'error',
				message: `Model "${modelId}" does not accept temperature according to the live models.dev catalog. Remove options.temperature.`,
			},
		];
	}
	if (traits?.reasoning !== true || !hasReasoningEffort(options)) return [];
	// The cause is the pair of options, so a change to either must re-check it.
	return [
		{
			parameterPath: 'options',
			severity: 'error',
			message: `Model "${modelId}" does not accept temperature together with a reasoning effort. Remove options.temperature or options.reasoningEffort.`,
		},
	];
}

function computeCatalogChatModelFindings(
	nodeType: string,
	parameters: Record<string, unknown>,
	catalog: ProviderCatalog | undefined,
): ChatModelFinding[] {
	const entry = resolveChatModelCatalogEntry(nodeType);
	const extracted = extractChatModelParameter(parameters);
	if (!catalog || !entry || !extracted || hasCustomBaseUrl(parameters)) return [];

	const provider = catalog[entry.modelsDevProviderId];
	const temperature = temperatureFindings(provider, extracted.modelId, parameters);
	if (!isDeprecatedModelId(provider, extracted.modelId)) return temperature;
	return [deprecatedModelFinding(extracted.key, extracted.modelId, provider), ...temperature];
}

/**
 * Locator values and credential names are user-controlled; keep them
 * single-line and short before embedding them in agent-facing guidance.
 */
function sanitizeForGuidance(value: string, maxLength = 120): string {
	const singleLine = value.replace(/\s+/g, ' ').trim();
	return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
}

/**
 * Ask the host which list-backed locator parameters the connected credential
 * cannot reach, and turn each into a parameter issue.
 */
export async function computeUnavailableLocatorIssues(
	context: InstanceAiContext,
	node: NodeJSON,
	parameters: Record<string, unknown>,
	typeVersion: number,
	credentialType: string,
	credential: { id: string; name: string },
): Promise<Record<string, string[]>> {
	if (!context.nodeService.findUnavailableLocatorValues) return {};

	const unavailable = await context.nodeService
		.findUnavailableLocatorValues({
			nodeType: node.type,
			version: typeVersion,
			credentialType,
			credentialId: credential.id,
			parameters,
		})
		.catch(() => []);

	const issues: Record<string, string[]> = {};
	for (const entry of unavailable) {
		const isModel = entry.name.toLowerCase().includes('model');
		const resourceType = isModel ? 'allowed models' : 'allowed options';
		// The credential list hides Gateway credits, so name the id that the lookup accepts.
		const lookup =
			credential.id === AI_GATEWAY_MANAGED_TAG
				? ` with nodeType "${node.type}", parameterPath "${entry.name}", credentialType "${credentialType}" and credentialId "${AI_GATEWAY_MANAGED_TAG}"`
				: '';
		issues[entry.name] = [
			`"${sanitizeForGuidance(entry.currentValue)}" isn't available with the connected credential "${sanitizeForGuidance(credential.name)}". ` +
				`Pick a value the credential offers instead — run get_node_parameter_options through call_tool${lookup} to list ${resourceType}.`,
		];
	}
	return issues;
}

function resolveStoredCredential(
	node: NodeJSON,
	credentialType: string,
): { id: string; name: string } | undefined {
	const selected = node.credentials?.[credentialType];
	if (!selected || typeof selected !== 'object') return undefined;

	if (isAiGatewayManagedCredential(selected)) {
		return { id: AI_GATEWAY_MANAGED_TAG, name: N8N_CONNECT_DISPLAY_NAME };
	}

	const id: unknown = Reflect.get(selected, 'id');
	const name: unknown = Reflect.get(selected, 'name');
	if (typeof id !== 'string' || id === '') return undefined;
	return { id, name: typeof name === 'string' && name !== '' ? name : id };
}

async function computeUnavailableModelFindings(
	context: InstanceAiContext,
	node: NodeJSON,
	parameters: Record<string, unknown>,
): Promise<ChatModelFinding[]> {
	const entry = resolveChatModelCatalogEntry(node.type);
	const storedCredential = entry && resolveStoredCredential(node, entry.credentialType);
	if (!entry || !storedCredential) return [];

	const issues = await computeUnavailableLocatorIssues(
		context,
		node,
		parameters,
		node.typeVersion ?? 1,
		entry.credentialType,
		storedCredential,
	);
	return Object.entries(issues).flatMap(([parameterPath, messages]) =>
		messages.map((message) => ({ parameterPath, message, severity: 'error' as const })),
	);
}

/**
 * Catalog + credential-scoped checks for chat-model nodes. Used at validate
 * time and as a deterministic post-build backstop. No hardcoded model lists —
 * judgments come from models.dev and live provider lookups only. Only a model
 * the connected credential cannot reach, or a parameter the model rejects,
 * is an error. A model the catalog marks deprecated is informational.
 */
export async function computeChatModelFindings(
	context: InstanceAiContext,
	node: NodeJSON,
): Promise<ChatModelFinding[]> {
	if (!isChatModelNode(node.type)) return [];

	const parameters = (node.parameters ?? {}) as Record<string, unknown>;
	const catalog = await loadCatalogWithTimeout(context.catalogFetch ?? context.modelFetch);
	return [
		...computeCatalogChatModelFindings(node.type, parameters, catalog),
		...(await computeUnavailableModelFindings(context, node, parameters)),
	];
}

/** Blocking chat-model problems keyed by top-level parameter name, for node issues. */
export async function computeChatModelValidationIssues(
	context: InstanceAiContext,
	node: NodeJSON,
): Promise<Record<string, string[]>> {
	const issues: Record<string, string[]> = {};
	for (const finding of await computeChatModelFindings(context, node)) {
		if (finding.severity !== 'error') continue;
		const key = finding.parameterPath.split('.')[0];
		issues[key] = [...(issues[key] ?? []), finding.message];
	}
	return issues;
}

/** Chat-model findings as build warnings, with the parameter path for the unchanged-node check. */
export async function computeChatModelValidationWarnings(
	context: InstanceAiContext,
	node: NodeJSON,
): Promise<ValidationWarning[]> {
	if (!node.name || node.disabled) return [];
	const nodeName = node.name;
	return (await computeChatModelFindings(context, node)).map((finding) => ({
		code: 'chat_model_validation',
		message: `${nodeName}: ${finding.message}`,
		nodeName,
		parameterPath: finding.parameterPath,
		severity: finding.severity,
	}));
}

/** A chat-model node name plus the parent agent/chain nodes it feeds via `ai_languageModel`. */
function relatedNamesForChatModelNode(
	nodeName: string,
	connections: IConnections | Record<string, unknown> | undefined,
): string[] {
	const names = [nodeName];
	if (connections) {
		names.push(
			...getChildNodes(
				connections as IConnections,
				nodeName,
				NodeConnectionTypes.AiLanguageModel,
				1,
			),
		);
	}
	return names;
}

/**
 * Chat-model node names plus parent agent/chain nodes they feed via
 * `ai_languageModel`. Provider errors often surface on the parent, not the
 * subnode — both must be considered for recovery classification.
 */
export function collectChatModelRelatedNodeNames(
	nodes: ReadonlyArray<{ name?: string; type?: string }>,
	connections: IConnections | Record<string, unknown> | undefined,
): Set<string> {
	const related = new Set<string>();
	for (const node of nodes) {
		if (node.name && isChatModelNode(node.type)) {
			for (const name of relatedNamesForChatModelNode(node.name, connections)) {
				related.add(name);
			}
		}
	}
	return related;
}

export interface ChatModelRecoveryContext {
	relatedNodeNames: Set<string>;
	/** Replacement model ids keyed by chat-model node name AND its parent agent/chain names. */
	suggestionsByNodeName: ReadonlyMap<string, string[]>;
	/**
	 * Node names (chat-model + parent agent/chain names) whose credential type
	 * is covered by n8n credits. Tracked per node so recovery never suggests
	 * credits for a provider the gateway does not cover.
	 */
	creditsCoveredNodeNames: ReadonlySet<string>;
}

/**
 * Precomputes everything the sync verification-failure classifier needs to
 * build chat-model recovery guidance: related node names, catalog-backed
 * replacement suggestions per node, and n8n-credits availability.
 */
export async function collectChatModelRecoveryContext(
	context: Pick<InstanceAiContext, 'credentialService' | 'modelFetch' | 'catalogFetch'>,
	nodes: ReadonlyArray<{ name?: string; type?: string; parameters?: Record<string, unknown> }>,
	connections: IConnections | Record<string, unknown> | undefined,
): Promise<ChatModelRecoveryContext> {
	const relatedNodeNames = collectChatModelRelatedNodeNames(nodes, connections);
	const suggestionsByNodeName = new Map<string, string[]>();
	const creditsCoveredNodeNames = new Set<string>();
	if (relatedNodeNames.size === 0) {
		return { relatedNodeNames, suggestionsByNodeName, creditsCoveredNodeNames };
	}

	const catalog = await loadCatalogWithTimeout(context.catalogFetch ?? context.modelFetch);
	const gatewaySupportByCredType = new Map<string, boolean>();
	for (const node of nodes) {
		if (!node.name || !isChatModelNode(node.type)) continue;
		const entry = resolveChatModelCatalogEntry(node.type);
		if (!entry) continue;

		const relatedNames = relatedNamesForChatModelNode(node.name, connections);
		const modelId = node.parameters && extractChatModelParameter(node.parameters)?.modelId;
		const suggestions = modelId
			? suggestSameFamilyModels(catalog?.[entry.modelsDevProviderId], modelId)
			: [];
		if (suggestions.length > 0) {
			for (const name of relatedNames) {
				suggestionsByNodeName.set(name, suggestions);
			}
		}

		if (context.credentialService.isAiGatewayCredentialType) {
			let supported = gatewaySupportByCredType.get(entry.credentialType);
			if (supported === undefined) {
				supported = await context.credentialService
					.isAiGatewayCredentialType(entry.credentialType)
					.catch(() => false);
				gatewaySupportByCredType.set(entry.credentialType, supported);
			}
			if (supported) {
				for (const name of relatedNames) {
					creditsCoveredNodeNames.add(name);
				}
			}
		}
	}

	return { relatedNodeNames, suggestionsByNodeName, creditsCoveredNodeNames };
}
