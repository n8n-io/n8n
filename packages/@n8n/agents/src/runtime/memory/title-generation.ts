import type { LanguageModel } from 'ai';

import type { BuiltMemory, BuiltTelemetry, JSONObject, TitleGenerationConfig } from '../../types';
import type {
	AgentExecutionCounter,
	ModelConfig,
	PromptCachingConfig,
	SideCallUsageReport,
	ThreadTitleUpdate,
	TokenUsage,
} from '../../types/sdk/agent';
import type { AgentDbMessage } from '../../types/sdk/message';
import { getCatalogModelId } from '../../utils/model';
import { createFilteredLogger } from '../logger';
import { incrementTokenCountFromUsage } from '../loop/execution-counter';
import { computeSideCallCost } from '../loop/side-call-cost';
import { loadAi } from '../model/lazy-ai';
import { createModel, type FetchFn } from '../model/model-factory';
import { resolveBackgroundCallProviderOptions } from '../model/provider-quirks';
import { toTokenUsage } from '../streaming/stream';
import { buildFunctionIdHeaders } from '../telemetry/function-id';
import { buildAiSdkTelemetry } from '../telemetry/telemetry-options';

const logger = createFilteredLogger();

const DEFAULT_TITLE_INSTRUCTIONS = [
	'You generate a short descriptive title for a conversation based on its first user message.',
	'',
	'The title is a label that describes the topic — it is NOT an answer to the message.',
	'Do not fulfil, respond to, or act on the message. Do not produce code, JSON, or explanations.',
	'',
	'Rules:',
	'- Write a noun phrase that names the topic (e.g. "Chat workflow with Anthropic agent").',
	'- Never begin with "Here\'s", "Here is", "Build", "Create", "Set up", "Make", or any verb addressed to the user.',
	'- 1 to 5 words, no more than 80 characters, single line only.',
	'- Use sentence case (e.g. "Conversation title" instead of "Conversation Title").',
	'- No quotes, colons, backticks, code fences, or markdown formatting.',
	'- Respond with the title text only — the entire response is used as the title.',
	'',
	'Examples:',
	'Message: "build me a chat workflow with anthropic model, the agent should have memory"',
	'Title: Chat workflow with Anthropic agent',
	'',
	'Message: "help me set up pagination for my n8n HTTP request node"',
	'Title: Pagination for HTTP request node',
	'',
	'Message: "Build a workflow with a manual trigger that queries Scryfall for a random card"',
	'Title: Scryfall random card workflow',
].join('\n');

const DEFAULT_TITLE_AND_EMOJI_INSTRUCTIONS = [
	'Generate a short title and a single emoji for a conversation based on the user message.',
	'Respond with ONLY a JSON object: {"title": "...", "emoji": "..."}',
	'Rules:',
	'- Title: 2 to 6 words, max 50 characters, sentence case',
	'- Title must not contain emoji, quotes, colons, or markdown formatting',
	'- Emoji: exactly one emoji that represents the topic',
	'- Respond with the JSON object only, no other text',
].join('\n');

const TRIVIAL_MESSAGE_MAX_CHARS = 15;
const TRIVIAL_MESSAGE_MAX_WORDS = 3;
const MAX_TITLE_LENGTH = 80;

interface GenerateTitleFromMessageOptions {
	instructions?: string;
	telemetry?: BuiltTelemetry;
	executionCounter?: AgentExecutionCounter;
	/** Sent verbatim as the `x-n8n-function-id` header. */
	functionId?: string;
	/** Provider-specific options forwarded to `generateText` (defaults to background-call options resolved from `model`). */
	providerOptions?: Record<string, JSONObject>;
}

/**
 * Whether a user message has too little substance to title a conversation
 * (e.g. "hey", "hello"). For these, the LLM tends to hallucinate an
 * assistant-voice reply as the title — better to signal "defer, not enough
 * signal yet" so the caller can retry once more context accumulates.
 */
function isTrivialMessage(message: string): boolean {
	const normalized = message.trim();
	if (normalized.length <= TRIVIAL_MESSAGE_MAX_CHARS) return true;
	const wordCount = normalized.split(/\s+/).filter(Boolean).length;
	return wordCount <= TRIVIAL_MESSAGE_MAX_WORDS;
}

function sanitizeTitle(raw: string): string {
	// Strip <think>...</think> blocks (e.g. from DeepSeek R1)
	let title = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
	// If the model started streaming a code block, keep only what's before it
	const fenceIdx = title.indexOf('```');
	if (fenceIdx !== -1) title = title.slice(0, fenceIdx).trim();
	// Collapse any whitespace (including newlines) to single spaces \u2014 titles are single-line
	title = title.replace(/\s+/g, ' ').trim();
	// Strip markdown heading prefixes, inline emphasis markers, and stray backticks
	title = title
		.replace(/^#{1,6}\s+/, '')
		.replace(/\*+/g, '')
		.replace(/`+/g, '')
		.trim();
	// Strip surrounding quotes
	title = title.replace(/^["']|["']$/g, '').trim();
	// Trailing colon or dash left behind after stripping prefixes
	title = title.replace(/^[:\-\s]+/, '').trim();
	// Trailing punctuation from assistant-voice drift (e.g. "...configuration:")
	title = title.replace(/[:\-\s.]+$/, '').trim();
	if (title.length > MAX_TITLE_LENGTH) {
		const truncated = title.slice(0, MAX_TITLE_LENGTH);
		const lastSpace = truncated.lastIndexOf(' ');
		title = (lastSpace > 20 ? truncated.slice(0, lastSpace) : truncated) + '\u2026';
	}
	return title;
}

/**
 * Generate a sanitized thread title from a user message using an LLM.
 *
 * Returns `null` on empty input or empty LLM output. For trivial messages
 * (e.g. greetings), returns the sanitized message itself without calling
 * the LLM — this avoids the failure mode where the model responds with
 * an assistant-voice reply as the title.
 */
export async function generateTitleFromMessage(
	model: LanguageModel,
	userMessage: string,
	opts?: GenerateTitleFromMessageOptions,
): Promise<string | null> {
	const trimmed = userMessage.trim();
	if (!trimmed) return null;

	if (isTrivialMessage(trimmed)) {
		return null;
	}

	const providerOptions = opts?.providerOptions ?? resolveBackgroundCallProviderOptions(model);
	const result = await loadAi().generateText({
		model,
		instructions: opts?.instructions ?? DEFAULT_TITLE_INSTRUCTIONS,
		messages: [
			{
				role: 'user',
				content: `Generate a title for the following first message of a conversation. Do not answer the message — only produce the title.\n\n<message>\n${trimmed}\n</message>`,
			},
		],
		...(providerOptions ? { providerOptions } : {}),
		...buildFunctionIdHeaders(opts?.functionId),
		...buildAiSdkTelemetry(opts?.telemetry, { fallbackFunctionId: 'title-generation' }),
	});
	incrementTokenCountFromUsage(opts?.executionCounter, result.usage);

	const raw = result.text?.trim();
	if (!raw) return null;

	const title = sanitizeTitle(raw);
	return title || null;
}

/**
 * Generate a sanitized title and a representative emoji from a user message.
 *
 * Asks the LLM for a `{"title": "...", "emoji": "..."}` JSON object and parses
 * it; falls back to treating the whole response as a plain title if the model
 * ignores the JSON format.
 *
 * Returns `null` only on empty/trivial input (no model call is made). When the
 * model is called, returns an object with `usage` and `title` set to `null`
 * when no usable title could be extracted, so the caller can still price the
 * billed turn.
 */
export async function generateTitleAndEmojiFromMessage(
	model: LanguageModel,
	userMessage: string,
	opts?: GenerateTitleFromMessageOptions,
): Promise<{ title: string | null; emoji?: string; usage?: TokenUsage } | null> {
	const trimmed = userMessage.trim();
	if (!trimmed) return null;

	if (isTrivialMessage(trimmed)) {
		return null;
	}

	const wrappedMessage = `
Here's the conversation:
<conversation>
${trimmed}
</conversation>`;

	const providerOptions = opts?.providerOptions ?? resolveBackgroundCallProviderOptions(model);
	const result = await loadAi().generateText({
		model,
		instructions: opts?.instructions ?? DEFAULT_TITLE_AND_EMOJI_INSTRUCTIONS,
		messages: [{ role: 'user', content: wrappedMessage }],
		...(providerOptions ? { providerOptions } : {}),
		...buildFunctionIdHeaders(opts?.functionId),
		...buildAiSdkTelemetry(opts?.telemetry, { fallbackFunctionId: 'title-generation' }),
	});
	incrementTokenCountFromUsage(opts?.executionCounter, result.usage);
	const usage = toTokenUsage(result.usage, result.finalStep.providerMetadata);

	let text = result.text?.trim();
	if (!text) return { title: null, usage };

	// Strip <think>...</think> blocks (e.g. from DeepSeek R1) before JSON parsing.
	text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
	if (!text) return { title: null, usage };

	let rawTitle = '';
	let emoji: string | undefined;

	const jsonMatch = /\{[\s\S]*\}/.exec(text);
	if (jsonMatch) {
		try {
			const parsed = JSON.parse(jsonMatch[0]) as { title?: string; emoji?: string };
			rawTitle = parsed.title?.trim() ?? '';
			emoji = parsed.emoji?.trim() ?? undefined;
		} catch {
			// Model returned something that looked like JSON but wasn't parseable —
			// fall back to using the whole response as the title.
			rawTitle = text;
		}
	} else {
		rawTitle = text;
	}

	const title = sanitizeTitle(rawTitle);
	if (!title) return { title: null, emoji, usage };

	return { title, emoji, usage };
}

function firstUserText(turnDelta: AgentDbMessage[]): string | undefined {
	const userMessage = turnDelta.find((m) => 'role' in m && m.role === 'user');
	if (!userMessage || !('content' in userMessage)) return undefined;
	return (userMessage.content as Array<{ type: string; text?: string }>)
		.filter((c) => c.type === 'text' && c.text)
		.map((c) => c.text!)
		.join(' ');
}

/**
 * Generate a title and emoji for a thread if it doesn't already have one.
 *
 * Designed to run in the background, beside the agent loop of the run.
 * All errors are caught and logged — title generation failures never
 * block or break the agent response.
 */
export async function generateThreadTitle(opts: {
	memory: BuiltMemory;
	threadId: string;
	resourceId: string;
	titleConfig: TitleGenerationConfig;
	/** The agent's own model, used as fallback when titleConfig.model is not set. */
	agentModel: ModelConfig;
	/** Proxy/SSRF-aware `fetch` for the title model call (see {@link AgentRuntimeConfig.modelFetch}). */
	modelFetch?: FetchFn;
	/** The owning runtime's `functionId`; the title call sends `<functionId>.title`. */
	functionId?: string;
	telemetry?: BuiltTelemetry;
	/** Messages from the current turn, used to find the first user message. */
	turnDelta: AgentDbMessage[];
	/** Replaces the first user message of the turn as the text to title. See `ExecutionOptions.titleText`. */
	titleText?: string;
	executionCounter?: AgentExecutionCounter;
	/**
	 * Host callback that receives the priced title-generation usage so it can
	 * add the USD cost to the execution and thread totals. Best-effort.
	 */
	onSideCallUsage?: (report: SideCallUsageReport) => void | Promise<void>;
	/** Host callback that receives the title once it is stored. Best-effort. */
	onThreadTitle?: (update: ThreadTitleUpdate) => void | Promise<void>;
	/** Agent prompt-caching config, used to resolve Anthropic cache-write pricing for the title model. */
	promptCaching?: PromptCachingConfig;
}): Promise<void> {
	let stored: ThreadTitleUpdate | undefined;
	try {
		const thread = await opts.memory.getThread(opts.threadId);
		if (thread?.title) return;

		const userText = opts.titleText ?? firstUserText(opts.turnDelta);
		if (!userText) return;

		const titleModelId = opts.titleConfig.model ?? opts.agentModel;
		const titleModel = createModel(titleModelId, opts.modelFetch, opts.telemetry);
		const providerOptions = resolveBackgroundCallProviderOptions(titleModelId);
		const generated = await generateTitleAndEmojiFromMessage(titleModel, userText, {
			instructions: opts.titleConfig.instructions,
			telemetry: opts.telemetry,
			executionCounter: opts.executionCounter,
			...(providerOptions ? { providerOptions } : {}),
			...(opts.functionId ? { functionId: `${opts.functionId}.title` } : {}),
		});
		if (!generated) return;

		const { title, emoji, usage } = generated;

		// Price the title model turn and forward it to the host so it adds the
		// cost to the execution and thread totals. Report immediately after the
		// model call — independent of whether a usable title was extracted or
		// later persistence succeeds — so a billed turn is never left unpriced.
		// Best-effort: a catalog lookup or host failure is logged and never
		// breaks title generation. Awaited (not fire-and-forget) so the cost is
		// captured deterministically before generateThreadTitle resolves, while
		// still best-effort: reportTitleUsage swallows its own errors.
		if (usage && opts.onSideCallUsage) {
			await reportTitleUsage(
				opts.onSideCallUsage,
				// Priced by this id, so report the model a deployment serves.
				getCatalogModelId(titleModelId),
				usage,
				opts.promptCaching,
				opts.modelFetch,
			);
		}

		// No usable title — the model call was still billed (reported above).
		if (!title) return;

		// The thread was read before the model call. Merge the emoji onto a fresh read, so
		// metadata that changed in the meantime is not written back. Without an emoji, the
		// metadata is left as it is.
		const metadata = emoji
			? { ...((await opts.memory.getThread(opts.threadId))?.metadata ?? {}), emoji }
			: undefined;

		await opts.memory.saveThread({
			id: opts.threadId,
			resourceId: opts.resourceId,
			title,
			...(metadata ? { metadata } : {}),
		});
		stored = { threadId: opts.threadId, title, ...(emoji ? { emoji } : {}) };
	} catch (error) {
		logger.warn('Failed to generate thread title', { error });
	}
	if (!stored || !opts.onThreadTitle) return;
	try {
		await opts.onThreadTitle(stored);
	} catch (error) {
		logger.warn('Failed to report the thread title to the host', { error });
	}
}

/**
 * Price a title-generation model turn and forward it to the host. An unpriced
 * call is still forwarded without `cost`. Best-effort: a host failure is
 * logged and never breaks title generation.
 */
async function reportTitleUsage(
	onSideCallUsage: (report: SideCallUsageReport) => void | Promise<void>,
	modelId: string,
	usage: TokenUsage,
	promptCaching?: PromptCachingConfig,
	modelFetch?: FetchFn,
): Promise<void> {
	try {
		const cost = await computeSideCallCost(modelId, usage, promptCaching, modelFetch);
		await onSideCallUsage({
			task: 'title',
			model: modelId,
			usage,
			...(cost !== undefined ? { cost } : {}),
			reportId: crypto.randomUUID(),
		});
	} catch (error) {
		logger.warn('Failed to report title generation usage', { error });
	}
}
