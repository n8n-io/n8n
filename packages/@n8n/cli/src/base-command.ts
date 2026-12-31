import { Command, Flags } from '@oclif/core';
import * as fs from 'node:fs';

import { isSameUrl, resolveApiUrl } from './api-url';
import { N8nClient, ApiError } from './client';
import { resolveConnection } from './config';
import { SavedOAuthSession } from './oauth/session';
import { formatOutput, applyJqFilter, type OutputFormat, type OutputOptions } from './output';

/** Exit codes following the RFC spec. */
export const EXIT_SUCCESS = 0;
export const EXIT_ERROR = 1;
export const EXIT_AUTH = 2;
export const EXIT_SOURCE_CHANGED = 3;
export const EXIT_BLOCKED = 4;

export abstract class BaseCommand extends Command {
	static override baseFlags = {
		url: Flags.string({
			char: 'u',
			description: 'n8n instance URL (or N8N_URL env var)',
			env: 'N8N_URL',
		}),
		apiKey: Flags.string({
			char: 'k',
			description: 'API key (or N8N_API_KEY env var)',
			env: 'N8N_API_KEY',
			aliases: ['api-key'],
		}),
		apiEndpoint: Flags.string({
			description:
				'Public API path of the instance, without the version (or N8N_PUBLIC_API_ENDPOINT env var). Defaults to "api".',
			env: 'N8N_PUBLIC_API_ENDPOINT',
			aliases: ['api-endpoint'],
		}),
		format: Flags.string({
			char: 'f',
			description: 'Output format. Defaults to json when stdout is piped.',
			options: ['table', 'json', 'id-only'],
		}),
		json: Flags.boolean({
			description: 'Output as JSON (shorthand for --format=json)',
			default: false,
		}),
		quiet: Flags.boolean({
			char: 'q',
			description: 'Suppress non-essential output',
			default: false,
		}),
		noHeader: Flags.boolean({
			description: 'Hide table headers (only affects table format)',
			default: false,
			aliases: ['no-header'],
		}),
		jq: Flags.string({
			description:
				"Apply a jq-style filter to JSON output (e.g. '.[0].id', '.[].name'). Implies --json.",
		}),
		debug: Flags.boolean({
			description: 'Print HTTP request/response details to stderr',
			default: false,
		}),
	};

	/** Resolve the effective output format from flags + TTY detection. */
	private resolveFormat(flags: { format?: string; json?: boolean; jq?: string }): OutputFormat {
		if (flags.jq) return 'json';
		if (flags.json) return 'json';
		if (flags.format) return flags.format as OutputFormat;
		// Auto-detect: use JSON when stdout is not a TTY (piped output)
		if (!process.stdout.isTTY) return 'json';
		return 'table';
	}

	/** Check if we're in JSON output mode. */
	protected isJsonMode(flags: { format?: string; json?: boolean; jq?: string }): boolean {
		return this.resolveFormat(flags) === 'json';
	}

	protected getClient(flags: {
		url?: string;
		apiKey?: string;
		apiEndpoint?: string;
		debug?: boolean;
	}): N8nClient {
		const { url, apiKey, apiEndpoint, oauth } = resolveConnection(flags);

		if (!url) {
			this.error(
				"No n8n URL configured.\nHint: Run 'n8n-cli config set-url <url>' or set N8N_URL.",
				{ exit: EXIT_ERROR },
			);
		}

		const debug = flags.debug
			? (msg: string) => process.stderr.write(`[debug] ${msg}\n`)
			: undefined;

		if (oauth) {
			// The tokens belong to one instance. Never send them to a different one.
			const { instanceUrl, apiUrl } = resolveApiUrl(url, apiEndpoint);
			if (!isSameUrl(oauth.resource, apiUrl)) {
				this.error(
					`You are not logged in to ${instanceUrl}.\nHint: Run 'n8n-cli login --url=${instanceUrl}' or set N8N_API_KEY.`,
					{ exit: EXIT_AUTH },
				);
			}
			return new N8nClient({
				baseUrl: url,
				accessTokens: new SavedOAuthSession(oauth),
				apiEndpoint,
				debug,
			});
		}

		if (!apiKey) {
			this.error("You are not logged in.\nHint: Run 'n8n-cli login' or set N8N_API_KEY.", {
				exit: EXIT_AUTH,
			});
		}

		return new N8nClient({ baseUrl: url, apiKey, apiEndpoint, debug });
	}

	protected output(
		data: unknown,
		flags: {
			format?: string;
			json?: boolean;
			quiet?: boolean;
			noHeader?: boolean;
			jq?: string;
		},
		options: Partial<OutputOptions> = {},
	): void {
		if (flags.quiet) return;

		// Apply jq filter if specified
		if (flags.jq) {
			const filtered = applyJqFilter(data, flags.jq);
			this.log(JSON.stringify(filtered, null, 2));
			return;
		}

		const format = this.resolveFormat(flags);
		const text = formatOutput(data, { format, noHeader: flags.noHeader, ...options });
		this.log(text);
	}

	/** Wrap execution with consistent error handling. */
	protected async execute(fn: () => Promise<void>): Promise<void> {
		try {
			await fn();
		} catch (error) {
			if (error instanceof ApiError) {
				const exitCode = error.statusCode === 401 ? EXIT_AUTH : EXIT_ERROR;
				const message = error.hint
					? `${error.message} (${error.statusCode})\nHint: ${error.hint}`
					: error.message;
				this.error(message, { exit: exitCode });
			}
			throw error;
		}
	}

	protected printWarnings(
		warnings: Array<{ message: string }> | undefined,
		flags: { quiet?: boolean; format?: string; json?: boolean; jq?: string },
	): { warnings?: Array<{ message: string }> } {
		if (!warnings?.length) return {};
		if (!flags.quiet && !this.isJsonMode(flags)) {
			for (const warning of warnings) this.logToStderr(`Warning: ${warning.message}`);
		}
		return { warnings };
	}

	/**
	 * Signal success. In JSON mode, outputs structured data instead of a human message.
	 * Pass `data` to provide machine-readable fields (e.g. { id, deleted: true }).
	 */
	protected succeed(
		message: string,
		flags: { quiet?: boolean; format?: string; json?: boolean; jq?: string },
		data?: Record<string, unknown>,
	): void {
		if (flags.quiet) return;
		if (this.isJsonMode(flags)) {
			this.log(JSON.stringify(data ?? { ok: true }));
		} else {
			this.log(message);
		}
		this.exit(EXIT_SUCCESS);
	}

	/** Read input from --file or --stdin. Errors if neither is provided. */
	protected readInput(flags: { file?: string; stdin?: boolean }): string {
		if (flags.stdin) {
			return fs.readFileSync(0, 'utf-8');
		}
		if (flags.file) {
			return fs.readFileSync(flags.file, 'utf-8');
		}
		this.error('Provide --file or --stdin');
	}
}
