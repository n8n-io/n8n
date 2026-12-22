import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod';

import {
	MCP_SERVER_APP_HTML_MAX_LENGTH,
	mcpServerAppSchema,
	mcpServerAppsSchema,
	mcpServerNameSchema,
	mcpServerSlugSchema,
	mcpServerToolNameSchema,
	type McpServerApp,
} from './mcp-server.schema';

const htmlEditSchema = z.strictObject({
	oldString: z
		.string()
		.min(1)
		.describe(
			'Text of the current HTML, character for character. It must occur one time, unless replaceAll is true',
		),
	newString: z.string().describe('The text that replaces it. Empty deletes the text'),
	replaceAll: z.boolean().describe('Replace each occurrence').optional(),
});

/**
 * A change to one app of a server draft, for the Assistant and the n8n MCP tools. It carries only
 * what changes, so an AI builder does not write the HTML and the other apps again for each edit.
 * Each description is on the value, not on its optional wrapper. The provider schema of the
 * Assistant keeps the description of a nested field only on a string or a boolean, so the
 * Assistant tool describes the lists and the samples on the patch as a whole.
 */
export const mcpServerAppPatchSchema = z.strictObject({
	id: mcpServerSlugSchema.describe(
		'The app ID. An ID that the server does not have creates an app: use a stable lowercase slug, and send name, html, entryToolIds, and samples',
	),
	remove: z.boolean().describe('true removes the app. Its tools stay on the server').optional(),
	name: mcpServerNameSchema.optional(),
	html: z
		.string()
		.describe('The full HTML. Only for a new app or a full rewrite. For a change, use htmlEdits')
		.optional(),
	htmlEdits: z
		.array(htmlEditSchema)
		.min(1)
		.max(50)
		.describe('Replacements in the HTML, in order. When one fails, n8n saves none of them')
		.optional(),
	entryToolIds: mcpServerAppSchema.shape.entryToolIds
		.describe('Replaces the list. Tool IDs that open this app for the model')
		.optional(),
	appOnlyToolIds: mcpServerAppSchema.shape.appOnlyToolIds
		.describe('Replaces the list. Tool IDs that only apps see')
		.optional(),
	sharedToolIds: mcpServerAppSchema.shape.sharedToolIds
		.describe('Replaces the list. Tool IDs that the model and apps see')
		.optional(),
	samples: z
		.record(mcpServerToolNameSchema, z.record(z.string(), z.unknown()).nullable())
		.describe(
			'Sample data by tool name. Each entry replaces the sample of that tool, and null removes it. The samples of the other tools stay',
		)
		.optional(),
	imageDomains: mcpServerAppSchema.shape.imageDomains
		.unwrap()
		.describe(
			'Replaces the list. Domains that the app can load images from over HTTPS, such as cdn.example.com or *.example.com. Empty removes all',
		)
		.optional(),
});
export type McpServerAppPatch = z.infer<typeof mcpServerAppPatchSchema>;

/**
 * Whether a person must review the change each time. An edit of the HTML, the name, or the samples
 * can take a session approval. A removal, a change of the tools, or new image domains cannot.
 */
export function mcpServerAppPatchNeedsReview(patch: unknown): boolean {
	if (!isRecord(patch)) return false;
	return (
		patch.remove === true ||
		patch.entryToolIds !== undefined ||
		patch.appOnlyToolIds !== undefined ||
		patch.sharedToolIds !== undefined ||
		patch.imageDomains !== undefined
	);
}

/** Inline images and fonts. An AI builder cannot use the data, and copies it with errors. */
const BASE64_RUN = /[A-Za-z0-9+/]{256,}={0,2}/g;
const BASE64_PLACEHOLDER = /\[base64 [0-9a-f]{8}, \d+ characters omitted\]/g;

function base64Placeholder(data: string): string {
	// FNV-1a. With the length, it identifies one run among the runs of one server.
	let hash = 0x811c9dc5;
	for (let i = 0; i < data.length; i++) {
		hash = Math.imul(hash ^ data.charCodeAt(i), 0x01000193);
	}
	const id = (hash >>> 0).toString(16).padStart(8, '0');
	return `[base64 ${id}, ${data.length} characters omitted]`;
}

function mapStrings(value: unknown, change: (text: string) => string): unknown {
	if (typeof value === 'string') return change(value);
	if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
	if (!isRecord(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)]),
	);
}

const withPlaceholders = (text: string) => text.replace(BASE64_RUN, base64Placeholder);

/** One app in the server overview of an AI builder, without its HTML and sample data. */
export function mcpServerAppSummary({ html, samples, ...app }: McpServerApp) {
	return { ...app, sampleToolNames: Object.keys(samples), htmlLength: html.length };
}

/**
 * One app for an AI builder to read. A placeholder replaces each long base64 run in the HTML and
 * the samples. `applyMcpServerAppPatch` puts the data back for each placeholder in a patch.
 */
export function mcpServerAppForReading(app: McpServerApp): McpServerApp {
	return {
		...app,
		html: withPlaceholders(app.html),
		samples: mcpServerAppSchema.shape.samples.parse(mapStrings(app.samples, withPlaceholders)),
	};
}

function shortened(text: string): string {
	return JSON.stringify(text.length > 80 ? `${text.slice(0, 80)}…` : text);
}

/**
 * The apps of a draft after one patch, or the reason why the patch does not apply. The caller
 * saves the result with the version ID of the draft that it read.
 */
export function applyMcpServerAppPatch(
	current: McpServerApp[],
	patchWithPlaceholders: McpServerAppPatch,
): { apps: McpServerApp[] } | { error: string } {
	const data = new Map<string, string>();
	mapStrings(current, (text) => {
		for (const run of text.match(BASE64_RUN) ?? []) data.set(base64Placeholder(run), run);
		return text;
	});
	let unknownPlaceholder = false;
	const patch = mcpServerAppPatchSchema.parse(
		mapStrings(patchWithPlaceholders, (text) =>
			text.replace(BASE64_PLACEHOLDER, (placeholder) => {
				unknownPlaceholder ||= !data.has(placeholder);
				return data.get(placeholder) ?? placeholder;
			}),
		),
	);
	if (unknownPlaceholder) {
		return {
			error:
				'A base64 placeholder is not in the draft. Read the app again, and copy each placeholder as it is.',
		};
	}

	const existing = current.find((app) => app.id === patch.id);
	if (patch.remove) {
		if (!existing) return { error: `The server has no app "${patch.id}".` };
		return { apps: current.filter((app) => app !== existing) };
	}

	const name = patch.name ?? existing?.name;
	const entryToolIds = patch.entryToolIds ?? existing?.entryToolIds;
	const savedHtml = patch.html ?? existing?.html;
	if (name === undefined || savedHtml === undefined || entryToolIds === undefined) {
		return {
			error: `The server has no app "${patch.id}". To create it, send name, html, and entryToolIds.`,
		};
	}
	let html = savedHtml;
	for (const { oldString, newString, replaceAll } of patch.htmlEdits ?? []) {
		const parts = html.split(oldString);
		if (parts.length === 1) {
			return {
				error: `htmlEdits: the HTML does not contain ${shortened(oldString)}. Read the app again, and copy the text as it is.`,
			};
		}
		if (parts.length > 2 && !replaceAll) {
			return {
				error: `htmlEdits: the HTML contains ${shortened(oldString)} ${parts.length - 1} times. Add the text around it to oldString, or set replaceAll.`,
			};
		}
		// Before the join: a few edits that repeat text can make a string that does not fit in memory.
		const growth = (parts.length - 1) * (newString.length - oldString.length);
		if (html.length + growth > MCP_SERVER_APP_HTML_MAX_LENGTH) {
			return {
				error: `htmlEdits: the HTML would have more than ${MCP_SERVER_APP_HTML_MAX_LENGTH} characters after the change of ${shortened(oldString)}.`,
			};
		}
		html = parts.join(newString);
	}
	const samples: McpServerApp['samples'] = {};
	for (const [toolName, sample] of Object.entries({ ...existing?.samples, ...patch.samples })) {
		if (sample !== null) samples[toolName] = sample;
	}

	const imageDomains = patch.imageDomains ?? existing?.imageDomains;
	const app = {
		id: patch.id,
		name,
		html,
		entryToolIds,
		appOnlyToolIds: patch.appOnlyToolIds ?? existing?.appOnlyToolIds ?? [],
		sharedToolIds: patch.sharedToolIds ?? existing?.sharedToolIds ?? [],
		samples,
		...(imageDomains?.length && { imageDomains }),
	};
	const apps = mcpServerAppsSchema.safeParse(
		existing ? current.map((other) => (other === existing ? app : other)) : [...current, app],
	);
	if (!apps.success) {
		const issues = apps.error.issues.map(({ path, message }) =>
			path.length ? `${path.slice(1).join('.') || 'app'}: ${message}` : message,
		);
		return { error: issues.join(' ') };
	}
	return { apps: apps.data };
}
