import type { BuiltTool, ToolContext } from '@n8n/agents';
import type { Logger } from '@n8n/backend-common';
import { Tool } from '@n8n/agents/tool';
import { OperationalError, UserError } from '@n8n/errors';
import type { CallToolResult, ToolDefinition } from '@n8n/mcp-browser';
import { tmpdir } from 'node:os';
import { z } from 'zod';

import {
	safeErrorDetails,
	type CloudBrowserSessionClosedReason,
	type CloudBrowserSessionManager,
} from './cloud-browser-session-manager';
import type { CloudBrowserSession } from './cloud-browser-session-provider';
import {
	CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS,
	CLOUD_BROWSER_START_SESSION_TOOL_NAME,
} from './cloud-browser.constants';
import { getRunOperationContext } from '../utils/run-operation-context';

/**
 * Toolkit tools the model gets in the cloud browser. A tool that is not in this list stays
 * hidden, so a new toolkit tool reaches the cloud browser only after someone adds it here.
 */
const CLOUD_BROWSER_TOOLKIT_TOOLS: ReadonlySet<string> = new Set([
	// Navigation
	'browser_navigate',
	'browser_back',
	'browser_forward',
	'browser_reload',
	// Page interaction
	'browser_click',
	'browser_type',
	'browser_press',
	'browser_hover',
	'browser_drag',
	'browser_select',
	'browser_scroll',
	'browser_dialog',
	'browser_wait',
	// Page inspection
	'browser_snapshot',
	'browser_content',
	'browser_console',
	'browser_network',
]);

const START_SESSION_DESCRIPTION =
	'Open a new cloud browser session and load a URL in it. ' +
	'Call this once, before you use any other browser tool, or when another browser tool tells you to. ' +
	'This closes the current browser session: its open pages, sign-ins and cookies are lost. ' +
	'To go to a different URL in the current session, use browser_navigate. ' +
	'The result includes a snapshot of the page, with refs for its elements.';

const SYSTEM_INSTRUCTION = `## Cloud browser
- Start with ${CLOUD_BROWSER_START_SESSION_TOOL_NAME}. It closes the current browser, so pages and sign-ins from before are gone. To open another URL in the same browser, use browser_navigate.
- ${CLOUD_BROWSER_START_SESSION_TOOL_NAME} and the navigation tools, for example browser_navigate, return a snapshot of the page. Do not call browser_snapshot for a page when its snapshot is in the last result.
- ${CLOUD_BROWSER_START_SESSION_TOOL_NAME} returns \`browserLocation\`: sites see the browser in \`proxyCountry\` when there is one, otherwise in \`regionCountry\`. Prices, currency, language and search results can follow that country. When the task needs another country, start a new session with proxyCountry.
- Use browser_content to read a page. Use browser_snapshot only to find an element to click or type into.
- Do only what the task asks. Do not submit forms, buy, send, delete or change settings unless the task asks for it.
- Never type passwords, codes or other secrets yourself.
- If a result says that no browser session is open, or that the session was closed, start a new session.`;

const URL_ERROR = `${CLOUD_BROWSER_START_SESSION_TOOL_NAME} needs a URL.`;
const PROXY_COUNTRY_ERROR = 'proxyCountry must be a two-letter country code, for example "DE".';
const NO_HOST_MESSAGE = 'This browser action only works on websites. Use a website address.';
const START_SESSION_HINT = `Call ${CLOUD_BROWSER_START_SESSION_TOOL_NAME} with a URL to open a session.`;
const NO_SESSION_MESSAGE = `No browser session is open. ${START_SESSION_HINT}`;
const SESSION_CLOSED_MESSAGES: Record<CloudBrowserSessionClosedReason, string> = {
	idleTimeout: `The browser session was closed because no browser tool was used for ${CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS / 60_000} minutes. Its pages, sign-ins and cookies are gone. ${START_SESSION_HINT}`,
	connectionLost: `The browser session closed unexpectedly. Its pages, sign-ins and cookies are gone. ${START_SESSION_HINT}`,
};
const NOT_AVAILABLE_MESSAGE = 'The browser is not available in this run.';
const TOOL_NOT_AVAILABLE_MESSAGE = 'This browser tool is not available.';
const TOOL_FAILED_MESSAGE = 'The browser tool failed.';
const RUN_CANCELLED_MESSAGE = 'The run was cancelled, so no browser session was opened.';
const TURNED_OFF_MESSAGE =
	'The cloud browser is no longer available, so no browser session was opened.';

/** Each field carries the error message the model sees when it is invalid. */
const startSessionInputSchema = z.object({
	url: z
		.string({ required_error: URL_ERROR, invalid_type_error: URL_ERROR })
		.url(URL_ERROR)
		.describe('Full URL to open'),
	proxyCountry: z
		.string({ invalid_type_error: PROXY_COUNTRY_ERROR })
		.regex(/^[a-z]{2}$/i, PROXY_COUNTRY_ERROR)
		.transform((country) => country.toUpperCase())
		.optional()
		.describe(
			'Optional. A two-letter country code, for example "DE". The browser then reaches sites through a residential proxy in that country, which is slower and costs more. ' +
				'Use it only when the task asks for results as seen from a specific country, or after a site blocked the browser, for example with an access denied page, a CAPTCHA that keeps coming back, or a message about automated traffic. ' +
				`In that case, call ${CLOUD_BROWSER_START_SESSION_TOOL_NAME} again with a country and try again.`,
		),
});

/** The part of a run that a browser tool reads. */
type BrowserToolRunContext = Pick<ToolContext, 'persistence' | 'hostContext' | 'abortSignal'>;

/**
 * Builds the cloud browser tools of an agent. Each tool acts on the session of
 * the thread of its run, so a cached runtime can serve many threads.
 */
export async function createCloudBrowserTools({
	sessions,
	isAvailable,
	agentId,
	projectId,
	logger,
}: {
	sessions: CloudBrowserSessionManager;
	/** Checked again before each new session: the browser can be turned off while a run lasts. */
	isAvailable: () => Promise<boolean>;
	agentId: string;
	/** The project of the agent. An instance agent has none. */
	projectId?: string;
	logger: Logger;
}): Promise<BuiltTool[]> {
	const attribution = { agentId, ...(projectId && { projectId }) };
	const { createBrowserTools } = await import('@n8n/mcp-browser');
	// Not connected to a browser: only the names, descriptions and schemas are read.
	const definitions = createBrowserTools({ mode: 'remote' }).tools.filter((tool) =>
		CLOUD_BROWSER_TOOLKIT_TOOLS.has(tool.name),
	);
	// No tool the cloud browser shows reads `dir`.
	const toolkitContext = { dir: tmpdir() };

	const runOnSession = async (threadId: string | undefined, name: string, args: unknown) => {
		if (!threadId) return errorResult(NOT_AVAILABLE_MESSAGE);
		return await sessions.use(threadId, async (toolkit) => {
			if (!toolkit) {
				const closedReason = sessions.closedReason(threadId);
				return errorResult(
					closedReason ? SESSION_CLOSED_MESSAGES[closedReason] : NO_SESSION_MESSAGE,
				);
			}
			const tool = toolkit.tools.find((candidate) => candidate.name === name);
			if (!tool) return errorResult(TOOL_NOT_AVAILABLE_MESSAGE);
			try {
				return await tool.execute(args, toolkitContext);
			} catch (error) {
				// A failed tool returns an error result and does not throw, so this error is unexpected.
				// Its message can contain data that the model must not see, so the model gets a fixed text.
				logger.warn('A cloud browser tool failed outside the toolkit', {
					threadId,
					tool: name,
					...safeErrorDetails(error),
				});
				return errorResult(TOOL_FAILED_MESSAGE);
			}
		});
	};

	const startSession = async (
		{ url, proxyCountry }: z.infer<typeof startSessionInputSchema>,
		ctx: BrowserToolRunContext,
	) => {
		if (!isWebsiteUrl(url)) return errorResult(NO_HOST_MESSAGE);

		const threadId = ctx.persistence?.threadId;
		const userId = getRunOperationContext(ctx.hostContext).requester?.id;
		if (!threadId || !userId) return errorResult(NOT_AVAILABLE_MESSAGE);
		if (!(await isAvailable())) return errorResult(TURNED_OFF_MESSAGE);
		// A cancelled run has released its session. Do not open one that nothing releases.
		if (ctx.abortSignal?.aborted) return errorResult(RUN_CANCELLED_MESSAGE);

		let session: CloudBrowserSession;
		try {
			session = await sessions.start({ userId, agentId, threadId, attribution }, { proxyCountry });
		} catch (error) {
			// Any other message can contain the connect URL of the session, which holds a signing key.
			return errorResult(
				error instanceof UserError
					? `Could not open a browser session: ${error.message}`
					: 'Could not open a browser session.',
			);
		}
		return withBrowserLocation(await runOnSession(threadId, 'browser_navigate', { url }), session);
	};

	const startSessionTool = new Tool(CLOUD_BROWSER_START_SESSION_TOOL_NAME)
		.description(START_SESSION_DESCRIPTION)
		.systemInstruction(SYSTEM_INSTRUCTION)
		.input(startSessionInputSchema)
		.untrustedOutput()
		.handler(async (input, ctx: BrowserToolRunContext) =>
			throwIfFailed(await startSession(input, ctx)),
		)
		.toModelOutput(toModelOutput)
		.build();

	const toolkitTools = definitions.map((definition: ToolDefinition) =>
		new Tool(definition.name)
			.description(definition.description)
			.input(definition.inputSchema)
			.untrustedOutput()
			.handler(async (args: unknown, ctx: BrowserToolRunContext) =>
				throwIfFailed(await runOnSession(ctx.persistence?.threadId, definition.name, args)),
			)
			.toModelOutput(toModelOutput)
			.build(),
	);

	return [startSessionTool, ...toolkitTools];
}

/** Whether the URL is an http or https address. A session only opens websites. */
function isWebsiteUrl(url: string): boolean {
	try {
		const { protocol } = new URL(url);
		return protocol === 'http:' || protocol === 'https:';
	} catch {
		return false;
	}
}

/**
 * Adds where sites see the browser to a successful result. The model reads the structured
 * content when there is one, so it goes there, first, to stay visible when a large page is cut.
 */
function withBrowserLocation(
	result: CallToolResult,
	{ regionCountry, proxyCountry }: CloudBrowserSession,
): CallToolResult {
	if (result.isError || !result.structuredContent) return result;
	if (!regionCountry && !proxyCountry) return result;
	const browserLocation = {
		...(regionCountry && { regionCountry }),
		...(proxyCountry && { proxyCountry }),
	};
	return { ...result, structuredContent: { browserLocation, ...result.structuredContent } };
}

function errorResult(message: string): CallToolResult {
	return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * Throws a failed result, so the run records the call as failed. The model gets the error
 * with the same text that it gets for a result.
 */
function throwIfFailed(result: CallToolResult): CallToolResult {
	if (result.isError) throw new OperationalError(modelTextOf(result));
	return result;
}

/** The model reads the structured content when there is one. It is the compact form of the result. */
function modelTextOf(result: CallToolResult): string {
	return result.structuredContent
		? JSON.stringify(result.structuredContent)
		: result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

function toModelOutput(result: CallToolResult) {
	return { type: 'content', value: [{ type: 'text', text: modelTextOf(result) }] };
}
