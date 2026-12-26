import { z } from 'zod/v3';

import type { BrowserConnection } from '../connection';
import { createLogger } from '../logger';
import { buildErrorResponse, enrichResponse, resolvePageContext } from './response-envelope';
import { redactCallToolResult } from '../redaction/redact';
import type {
	AffectedResource,
	CallToolResult,
	ConnectionState,
	ToolContext,
	ToolDefinition,
} from '../types';

const log = createLogger('connected-tool');

// ---------------------------------------------------------------------------
// Re-export schemas so existing tool files can keep importing from helpers
// ---------------------------------------------------------------------------

export {
	consoleSummarySchema,
	elementTargetSchema,
	modalStateSchema,
	pageIdField,
	snapshotField,
	withSnapshotEnvelope,
} from './schemas';
export type { ElementTargetInput } from './schemas';

// ---------------------------------------------------------------------------
// Connected tool input constraint — every tool must have at least pageId
// ---------------------------------------------------------------------------

type ConnectedToolInput = { pageId?: string; snapshot?: 'interactive' | 'non-interactive' };

// ---------------------------------------------------------------------------
// Connected tool options
// ---------------------------------------------------------------------------

export interface ConnectedToolOptions {
	/** Append an accessibility snapshot to the response after the action. */
	autoSnapshot?: boolean;
	/** Annotate the auto-snapshot with interactive refs. Defaults to the adapter default (true). */
	snapshotInteractive?: boolean;
	/** Wrap the action in waitForCompletion (network/navigation settle). */
	waitForCompletion?: boolean;
	/** Skip post-action enrichment (snapshot, tab diff, etc.). Use for destructive actions like tab close. */
	skipEnrichment?: boolean;
}

// ---------------------------------------------------------------------------
// Domain extraction helper
// ---------------------------------------------------------------------------

export function extractDomain(url: string): string {
	try {
		return new URL(url).hostname || 'browser';
	} catch {
		return 'browser';
	}
}

/** Whether the URL is an http or https address. Tools open only websites. */
export function isWebsiteUrl(url: string): boolean {
	try {
		const { protocol } = new URL(url);
		return protocol === 'http:' || protocol === 'https:';
	} catch {
		return false;
	}
}

/** A URL argument that a tool opens in the browser. Only http and https URLs are accepted. */
export const websiteUrlField = z
	.string()
	.refine(isWebsiteUrl, { message: 'Use an http or https URL.' });

// ---------------------------------------------------------------------------
// Tool factory: connection-scoped tool with automatic page resolution
// ---------------------------------------------------------------------------

/**
 * Create a tool that operates on the active browser connection.
 * Handles connection lookup, page resolution, error formatting,
 * and optional post-action response enrichment (snapshot, modals, console).
 */
export function createConnectedTool<
	TSchema extends z.ZodType<ConnectedToolInput & Record<string, unknown>>,
>(
	connection: BrowserConnection,
	name: string,
	description: string,
	inputSchema: TSchema,
	fn: (
		state: ConnectionState,
		input: z.infer<TSchema>,
		pageId: string,
		context: ToolContext,
	) => Promise<CallToolResult>,
	outputSchema?: z.ZodObject<z.ZodRawShape>,
	options?: ConnectedToolOptions,
	getResourceFromArgs?: (args: z.infer<TSchema>) => string,
): ToolDefinition<TSchema> {
	return {
		name,
		description,
		inputSchema,
		outputSchema,
		async execute(args: z.infer<TSchema>, context: ToolContext) {
			const effectiveOptions: ConnectedToolOptions = args.snapshot
				? { ...options, autoSnapshot: true, snapshotInteractive: args.snapshot === 'interactive' }
				: (options ?? {});
			connection.beginToolCall();
			try {
				const { state, pageId } = resolvePageContext(connection, args);

				// Snapshot tab IDs before the action so we can detect new tabs
				let tabsBefore: Set<string> | undefined;
				if (!options?.skipEnrichment) {
					tabsBefore = new Set(await state.adapter.listTabIds());
					log.debug(`tabsBefore snapshot: ${tabsBefore.size} tab(s)`);
				}

				const result = options?.waitForCompletion
					? await state.adapter.waitForCompletion(
							pageId,
							async () => await fn(state, args, pageId, context),
						)
					: await fn(state, args, pageId, context);

				if (!options?.skipEnrichment) {
					// Re-resolve: tab-creating actions (tab_open) update activePageId
					const enrichPageId = state.activePageId || pageId;
					await enrichResponse(result, state, enrichPageId, effectiveOptions, tabsBefore);
				}
				// Sync live URL back to state.pages so the cache stays fresh
				const currentUrl = state.adapter.getPageUrl(pageId);
				if (currentUrl) {
					const pageInfo = state.pages.get(pageId);
					if (pageInfo) pageInfo.url = currentUrl;
				}

				return redactCallToolResult(result);
			} catch (error) {
				return redactCallToolResult(
					await buildErrorResponse(
						connection.explainFailure(error),
						connection,
						args,
						effectiveOptions,
					),
				);
			}
		},
		getAffectedResources(args: z.infer<TSchema>, _context: ToolContext): AffectedResource[] {
			const resource = getResourceFromArgs
				? getResourceFromArgs(args)
				: getConnectionResource(connection);
			return [
				{ toolGroup: 'browser', kind: 'host', resource, description: `Browser: ${resource}` },
			];
		},
	};
}

function getConnectionResource(connection: BrowserConnection): string {
	try {
		const state = connection.getConnection();
		// Get live URL from Playwright (not the stale pages map)
		const liveUrl = state.adapter.getPageUrl(state.activePageId);
		if (liveUrl) return extractDomain(liveUrl);
		// Fallback to cached pages map
		const activePage = state.pages.get(state.activePageId);
		return activePage?.url ? extractDomain(activePage.url) : 'browser';
	} catch {
		// Not connected or other error — use generic resource
		return 'browser';
	}
}
