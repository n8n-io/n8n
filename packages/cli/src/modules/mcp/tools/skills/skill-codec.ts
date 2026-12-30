import type { AgentSkill, AgentSkillReference } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { LRUCache } from 'lru-cache';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { McpSkillContent, McpSkillFile, McpSkillListItem } from '@n8n/backend-module-skills';

/**
 * The MCP skills extension (`io.modelcontextprotocol/skills`): the `SKILL.md` text, the
 * `skill://` URIs, and the digests. The instance MCP and each custom MCP server serve skills
 * with this codec. Each gives its own `McpSkillSource`, which decides which skills it serves.
 */
export const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';

export const SKILL_MD_PATH = 'SKILL.md';

const SKILL_NAME_MAX_LENGTH = 64;
/** The file entries that the list cache keeps, over all skill versions. */
const ENTRY_CACHE_MAX_RESOURCES = 50_000;
const SKILL_MD_URI_PATTERN = /^skill:\/\/([^/]+)\/([^/]+)\/SKILL\.md$/;
const SKILL_FILE_URI_PATTERN = /^skill:\/\/([^/]+)\/([^/]+)\/(.+)$/;

/** How long a client can keep a `skills/list` answer. */
export const SKILLS_LIST_TTL_MS = 60_000;

export const skillsListParams = z.object({
	cursor: z
		.string()
		.regex(/^\d{1,15}$/)
		.optional(),
});
export const skillsGetParams = z.object({ uri: z.string() });

/** The skills that one MCP server serves, and the reads that they take. */
export interface McpSkillSource {
	/** One page of skills. Reads no content for a version that `isKnown` accepts. */
	list(
		skip: number,
		take: number,
		isKnown: (versionId: string) => boolean,
	): Promise<{ count: number; skills: McpSkillListItem[] }>;
	read(skillId: string): Promise<McpSkillContent | null>;
	readFile(skillId: string, path: string): Promise<McpSkillFile | null>;
}

function toSlug(text: string): string {
	return text
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.slice(0, SKILL_NAME_MAX_LENGTH)
		.replace(/^-|-$/g, '');
}

export function toSkillName(hubName: string, skillId: string): string {
	return toSlug(hubName) || toSlug(skillId);
}

function toUriPath(filePath: string): string {
	return filePath.split('/').map(encodeURIComponent).join('/');
}

export function fromUriPath(uriPath: string): string | undefined {
	try {
		return decodeURIComponent(uriPath);
	} catch {
		return undefined;
	}
}

function referenceList(references: AgentSkill['references'] = []): string {
	if (references.length === 0) return '';
	const links = references.map(
		(reference) => `- [${reference.path}](${toUriPath(reference.path)})`,
	);
	return `\n\n## References\n\n${links.join('\n')}`;
}

function skillFiles(skill: AgentSkill, name: string): AgentSkillReference[] {
	const skillMd = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.instructions}${referenceList(skill.references)}\n`;
	return [{ path: SKILL_MD_PATH, content: skillMd }, ...(skill.references ?? [])];
}

function fileResource(uri: string, file: AgentSkillReference) {
	const content = Buffer.from(file.content, file.isBinary ? 'base64' : 'utf8');
	return {
		uri,
		digest: `sha256:${createHash('sha256').update(content).digest('hex')}`,
		size: content.length,
	};
}

export function toSkillEntry(skillId: string, skill: AgentSkill) {
	const name = toSkillName(skill.name, skillId);
	const root = `skill://${skillId}/${name}`;
	const resources = skillFiles(skill, name).map((file) =>
		fileResource(`${root}/${toUriPath(file.path)}`, file),
	);
	const [skillMd] = resources;
	return {
		uri: skillMd.uri,
		frontmatter: { name, description: skill.description },
		digest: skillMd.digest,
		resources,
	};
}

export type SkillEntry = ReturnType<typeof toSkillEntry>;

/** The parts of a `skill://<skillId>/<name>/<path>` URI, with the path decoded. */
export type SkillFileAddress = { skillId: string; name: string; path: string };

export function parseSkillFileUri(uri: string): SkillFileAddress | null {
	const [, skillId, name, uriPath] = SKILL_FILE_URI_PATTERN.exec(uri) ?? [];
	if (!skillId || !name || !uriPath) return null;
	const path = fromUriPath(uriPath);
	return path === undefined ? null : { skillId, name, path };
}

/** The `resources/read` contents of one file of a skill. */
export function toFileContents(uri: string, file: AgentSkillReference) {
	return file.isBinary
		? { uri, mimeType: 'application/octet-stream', blob: file.content }
		: {
				uri,
				mimeType: /\.(md|markdown)$/i.test(file.path) ? 'text/markdown' : 'text/plain',
				text: file.content,
			};
}

export type SkillFileContents = ReturnType<typeof toFileContents>;

/** A file that a source found, with what the reader needs for telemetry. */
export type FoundSkillFile = Pick<McpSkillFile, 'id' | 'projectId' | 'origin' | 'file'>;

@Service()
export class McpSkillCodec {
	/**
	 * Entries by skill version id. An entry holds the digest of every file, and a version never
	 * changes, so a list reads and hashes the files of a version one time.
	 */
	private readonly entries = new LRUCache<string, SkillEntry>({
		maxSize: ENTRY_CACHE_MAX_RESOURCES,
		sizeCalculation: (entry) => entry.resources.length,
	});

	/** One `skills/list` page. `count` is the number of skills on all pages. */
	async list(source: McpSkillSource, skip: number, take: number) {
		// Keep the entries that the check found. A later read of the cache could miss them.
		const known = new Map<string, SkillEntry>();
		const page = await source.list(skip, take, (versionId) => {
			const entry = this.entries.get(versionId);
			if (entry) known.set(versionId, entry);
			return entry !== undefined;
		});
		const skills = page.skills.flatMap(({ versionId, content }) => {
			const entry = known.get(versionId) ?? (content ? this.entryOf(content) : undefined);
			return entry ? [entry] : [];
		});
		const next = skip + take;
		return {
			skills,
			...(next < page.count ? { nextCursor: String(next) } : {}),
		};
	}

	/** The skill of a `skills/get` URI, or `null` when the source does not serve it. */
	async get(source: McpSkillSource, uri: string) {
		const [, skillId, name] = SKILL_MD_URI_PATTERN.exec(uri) ?? [];
		const found = await this.skillAt(source, skillId, name);
		return found ? { ...found, entry: this.entryOf(found) } : null;
	}

	/**
	 * One file of a skill, or `null` when the source does not serve it. Only a SKILL.md read loads
	 * the skill, because it lists every file.
	 */
	async readFile(
		source: McpSkillSource,
		{ skillId, name, path }: SkillFileAddress,
	): Promise<FoundSkillFile | null> {
		if (path === SKILL_MD_PATH) {
			const found = await this.skillAt(source, skillId, name);
			return found ? { ...found, file: skillFiles(found.skill, found.name)[0] } : null;
		}
		const found = await source.readFile(skillId, path);
		return found && toSkillName(found.name, skillId) === name ? found : null;
	}

	private entryOf(content: McpSkillContent): SkillEntry {
		const cached = this.entries.get(content.versionId);
		if (cached) return cached;
		const entry = toSkillEntry(content.id, content.skill);
		this.entries.set(content.versionId, entry);
		return entry;
	}

	private async skillAt(source: McpSkillSource, skillId: unknown, name: unknown) {
		if (typeof skillId !== 'string' || typeof name !== 'string') return null;
		const content = await source.read(skillId);
		if (!content || toSkillName(content.skill.name, skillId) !== name) return null;
		return { ...content, name };
	}
}
