import { z } from 'zod/v3';

import type { BrowserConnection } from '../connection';
import { createConnectedTool, pageIdField } from './helpers';
import {
	captureSpanOf,
	containsRedactionMarker,
	createRedactionMarkerFormatter,
} from '../redaction/redact';
import { analyzeHtmlSensitivity } from '../sensitivity/analyze-html';
import type {
	AffectedResource,
	CreateCredentialPayload,
	SecretsBuffer,
	ToolContext,
	ToolDefinition,
} from '../types';
import { formatCallToolResult } from '../utils';

export function createCredentialTools(connection: BrowserConnection): ToolDefinition[] {
	return [browserCaptureSecret(connection), browserCreateCredential(connection)];
}

/** Display/approval id reported by `browser_create_credential`. Not a hostname. */
const BROWSER_CREDENTIALS_RESOURCE = 'credentials';

// ---------------------------------------------------------------------------
// browser_capture_secret
// ---------------------------------------------------------------------------

const browserCaptureSecretSchema = z
	.object({
		credentialsKey: z
			.string()
			.describe('Key grouping related fields for one credential (e.g. "gcp-setup")'),
		field: z.string().describe('Field name to store the captured value under (e.g. "clientId")'),
		pageId: pageIdField,
		element: z.union([
			z.object({
				ref: z.string().describe('Element ref from browser_snapshot whose value will be captured'),
			}),
			z.object({
				redactedKey: z
					.string()
					.describe(
						'Redacted secret ID as returned in the snapshots. Example "[REDACTED:password:1]"',
					),
			}),
		]),
	})
	.describe(
		'Capture a secret value from a DOM element into the session buffer. Call `browser_snapshot` with `{ "interactive": false }` before capturing to see secrets that are not inside interactive elements. ' +
			'Pass element as `{ "ref": "e12" }` for interactive elements, or `{ "redactedKey": "[REDACTED:password:1]" }` for non-interactive elements',
	);

function browserCaptureSecret(
	connection: BrowserConnection,
): ToolDefinition<typeof browserCaptureSecretSchema> {
	return createConnectedTool(
		connection,
		'browser_capture_secret',
		'Read a secret value from a DOM element (identified by a snapshot ref) and store it in the session buffer. The value is never returned to the LLM. Use browser_create_credential to assemble buffered secrets into a credential.',
		browserCaptureSecretSchema,
		async (state, args, pageId, context) => {
			requireSecretsBuffer(context);
			let value = '';
			if ('redactedKey' in args.element) {
				const { redactedKey } = args.element;
				const sensitivity = analyzeHtmlSensitivity(await state.adapter.probePageHtml(pageId));
				if (sensitivity.ok) {
					const formatMarker = createRedactionMarkerFormatter(sensitivity.hits);
					const byMarker = new Map(sensitivity.hits.map((hit) => [formatMarker(hit), hit]));

					const hit = byMarker.get(redactedKey);
					if (!hit) {
						throw new Error(`The marker "${redactedKey}" was not found.`);
					}
					// Better to send the agent back for a fresh snapshot than to store a
					// value that may be a fragment of the real one.
					if (hit.captureBlocked) {
						throw new Error(
							`"${redactedKey}" cannot be captured because ${hit.captureBlocked}. Take a fresh snapshot and capture the element that holds the value.`,
						);
					}
					value = captureSpanOf(hit);
				} else {
					throw new Error(`Secret capturing failed with error: ${sensitivity.error}`);
				}
			} else {
				value = await state.adapter.getElementValue(pageId, { ref: args.element.ref });
			}
			// Both would only fail once the provider is called.
			if (!value) {
				throw new Error(
					`The element for "${args.field}" holds no value. Take a fresh snapshot and capture the element that shows the secret.`,
				);
			}
			if (containsRedactionMarker(value)) {
				throw new Error(
					`The value read for "${args.field}" is a redaction marker, not a secret. Take a fresh snapshot and capture the element that holds the value.`,
				);
			}
			context.secretsBuffer.capture(args.credentialsKey, args.field, value);
			return formatCallToolResult({ ok: true, fieldsCaptured: [args.field] });
		},
		undefined,
		{ skipEnrichment: true },
	);
}

// ---------------------------------------------------------------------------
// browser_create_credential
// ---------------------------------------------------------------------------

export const browserCreateCredentialSchema = z
	.object({
		credentialsKey: z
			.string()
			.describe('Key identifying the buffered secrets group to use (e.g. "gcp-setup")'),
		type: z.string().describe('n8n credential type (e.g. "anthropicApi", "googleApi")'),
		name: z.string().describe('Display name for the new credential'),
		data: z
			.record(z.unknown())
			.optional()
			.describe('Literal (non-secret) credential fields, may be nested'),
		resolveData: z
			.record(z.unknown())
			.optional()
			.describe(
				'Same nested shape as data, but leaf string values are field names from the captured buffer. All leaves must resolve.',
			),
		projectId: z.string().optional().describe('Project to create the credential in'),
		clear: z
			.boolean()
			.optional()
			.describe('Clear the session buffer for credentialsKey after success (default: true)'),
	})
	.describe('Assemble buffered secrets into an n8n credential');

function browserCreateCredential(
	_connection: BrowserConnection,
): ToolDefinition<typeof browserCreateCredentialSchema> {
	return {
		name: 'browser_create_credential',
		description:
			'Assemble secrets captured with browser_capture_secret into a new n8n credential. Literal fields go in `data`; fields that must come from the buffer go in `resolveData` (leaf values are buffer field names). The buffer is cleared after success unless clear=false.',
		inputSchema: browserCreateCredentialSchema,
		async execute(args, context: ToolContext) {
			requireSecretsBuffer(context);
			requireCreateCredential(context);

			const captured = context.secretsBuffer.getFields(args.credentialsKey);
			if (!captured) {
				throw new Error(
					`No captured fields found for credentialsKey "${args.credentialsKey}". Call browser_capture_secret first.`,
				);
			}

			const resolvedSecrets = args.resolveData ? resolveSecrets(args.resolveData, captured) : {};
			const mergedData = deepMerge(args.data ?? {}, resolvedSecrets);

			const credential = await context.createCredential({
				name: args.name,
				type: args.type,
				data: mergedData,
				projectId: args.projectId,
			} satisfies CreateCredentialPayload);

			if (args.clear !== false) {
				context.secretsBuffer.clear(args.credentialsKey);
			}

			return formatCallToolResult({ ok: true, credentialId: credential.credentialId });
		},
		getAffectedResources(args): AffectedResource[] {
			// The confirmation card shows this description, so name the credential being
			// created rather than the tool doing it.
			return [
				{
					toolGroup: 'browser',
					kind: 'credential-write',
					resource: BROWSER_CREDENTIALS_RESOURCE,
					description: `Create credential "${args.name}" (${args.type})`,
				},
			];
		},
	};
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireSecretsBuffer(
	context: ToolContext,
): asserts context is ToolContext & { secretsBuffer: SecretsBuffer } {
	if (!context.secretsBuffer) {
		throw new Error('This tool is only available when running inside the n8n gateway context.');
	}
}

function requireCreateCredential(context: ToolContext): asserts context is ToolContext & {
	createCredential: (payload: CreateCredentialPayload) => Promise<{ credentialId: string }>;
} {
	if (!context.createCredential) {
		throw new Error('This tool is only available when running inside the n8n gateway context.');
	}
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resolveSecret(key: string, value: unknown, captured: Map<string, string>): unknown {
	if (isObjectRecord(value)) return resolveSecrets(value, captured);
	if (typeof value !== 'string') {
		throw new Error(
			`resolveData leaf values must be strings (field names). Got ${typeof value} for key "${key}".`,
		);
	}
	if (!captured.has(value)) {
		throw new Error(
			`resolveData references field "${value}" which was not captured. Call browser_capture_secret with field="${value}" first.`,
		);
	}
	return captured.get(value);
}

/**
 * Recursively walk `resolveData`. Every leaf string value is a field name to
 * look up in `captured`. Throws if a field name is not found.
 */
function resolveSecrets(
	resolveData: Record<string, unknown>,
	captured: Map<string, string>,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(resolveData).map(([key, value]) => [key, resolveSecret(key, value, captured)]),
	);
}

/** Deep merge two plain objects. Values from `override` win on collision. */
function deepMerge(
	base: Record<string, unknown>,
	override: Record<string, unknown>,
): Record<string, unknown> {
	return Object.fromEntries([
		...Object.entries(base),
		...Object.entries(override).map(([key, overrideVal]) => {
			const baseVal = Object.hasOwn(base, key) ? base[key] : undefined;
			return [
				key,
				isObjectRecord(overrideVal) && isObjectRecord(baseVal)
					? deepMerge(baseVal, overrideVal)
					: overrideVal,
			];
		}),
	]);
}
