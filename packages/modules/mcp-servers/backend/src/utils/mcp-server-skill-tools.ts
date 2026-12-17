import { MCP_SERVER_SKILL_TOOL_NAMES } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v3';

import type { SkillExtensionEntry, SkillFileContents } from '../ports/skill.port';

/** The MCP skills extension. A server with a working skill declares it. */
export const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';

/** The `_meta` key of the client capabilities on a request of protocol revision 2026-07-28. */
const CLIENT_CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities';

/**
 * Whether the client of this request says that it supports the skills extension. Only a
 * request of protocol revision 2026-07-28 carries the client capabilities. A 2025 request does
 * not, because the endpoint keeps no session after `initialize`, so the answer is `false`.
 */
export function declaresSkillsExtension(envelope: unknown): boolean {
	if (!isRecord(envelope)) return false;
	const capabilities = envelope[CLIENT_CAPABILITIES_META_KEY];
	if (!isRecord(capabilities) || !isRecord(capabilities.extensions)) return false;
	return SKILLS_EXTENSION_ID in capabilities.extensions;
}

export const readSkillArguments = z.object({ uri: z.string().min(1) });

// As in the runtime service: the type resolves the CommonJS declarations of the SDK.
type Tool = import('@modelcontextprotocol/server').ListToolsResult['tools'][number];

/** The tools that read the skills, for a client without the skills extension. */
export const SKILL_TOOLS: Tool[] = [
	{
		name: MCP_SERVER_SKILL_TOOL_NAMES.list,
		description:
			'List the skills of this server. A skill is a set of instructions for a task. Read the SKILL.md of a skill with read_skill before you do its task.',
		inputSchema: { type: 'object', properties: {} },
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
	{
		name: MCP_SERVER_SKILL_TOOL_NAMES.read,
		description:
			'Read the SKILL.md or a reference file of a skill. Use a URI from list_skills, or a link in a SKILL.md resolved against its URI.',
		inputSchema: {
			type: 'object',
			properties: {
				uri: { type: 'string', description: 'The skill:// URI of the file' },
			},
			required: ['uri'],
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
];

/** The `list_skills` result: the skills with the URIs of their files. */
export function toSkillList(entries: SkillExtensionEntry[]) {
	return {
		skills: entries.map((entry) => ({
			name: entry.frontmatter.name,
			description: entry.frontmatter.description,
			uri: entry.uri,
			files: entry.resources.map((resource) => resource.uri).filter((uri) => uri !== entry.uri),
		})),
	};
}

/** The text of a file for `read_skill`. A binary file has no text, so the tool says so. */
export function toSkillFileText(contents: SkillFileContents): string {
	if ('text' in contents) return contents.text;
	return `The file ${contents.uri} is binary (${contents.mimeType}). This tool reads only text files.`;
}
