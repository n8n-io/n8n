import type { McpServerSkillContent, McpServerSkillScope } from '@n8n/api-types';
import type { OperationContext, User } from '@n8n/db';

/**
 * Whether a server of the project can serve a skill. `moved`: another project owns the skill
 * now, so the server keeps the name that it stored. `deleted`: the skill no longer exists.
 */
export type SkillCheck =
	| { available: true; name: string; description: string; scope: McpServerSkillScope }
	| { available: false; reason: 'deleted' }
	| { available: false; reason: 'moved' };

/** A skill of the project or an instance skill, for the skill picker. */
export type SkillListItem = {
	skillId: string;
	name: string;
	description: string;
	scope: McpServerSkillScope;
};

/** One skill of `skills/list` and `skills/get`, as the MCP skills extension defines it. */
export type SkillExtensionEntry = {
	uri: string;
	frontmatter: { name: string; description: string };
	digest: string;
	resources: Array<{ uri: string; digest: string; size: number }>;
};

/** The contents of one `resources/read` answer for a skill file. */
export type SkillFileContents =
	| { uri: string; mimeType: string; text: string }
	| { uri: string; mimeType: string; blob: string };

/**
 * The skills of a server, through the codec of the instance MCP. A server serves the skills of
 * its project and the instance skills. Each runtime read (`list`, `get`, `readFile`) takes the
 * skill ids of the server, so a client never reads a skill that is not on the server.
 */
export abstract class SkillPort {
	/** Whether `user` can delete the skill. */
	abstract canDelete(user: User, skillId: string): Promise<boolean>;

	/**
	 * One entry for each given id. With `reader`, a skill that this user cannot read is
	 * `deleted`, so a builder adds only the skills that they can read.
	 */
	abstract check(
		projectId: string,
		skillIds: string[],
		reader?: User,
	): Promise<Map<string, SkillCheck>>;

	/**
	 * The id of the latest version of each skill, keyed by skill id. A server serves that version,
	 * so the publish event records it. A deleted skill has no entry.
	 */
	abstract liveVersionIds(skillIds: string[], ctx: OperationContext): Promise<Map<string, string>>;

	/**
	 * The skills of the project and the instance skills in name order, at most `limit`. Only the
	 * skills that `user` can read.
	 */
	abstract search(
		user: User,
		projectId: string,
		options: { query?: string; limit: number },
	): Promise<{ skills: SkillListItem[]; more: boolean }>;

	/** The latest saved version of one skill, as the builder sees it. `null` when `user` cannot read it. */
	abstract content(
		user: User,
		projectId: string,
		skillId: string,
	): Promise<McpServerSkillContent | null>;

	/** One `skills/list` page. A skill that the server cannot serve is left out. */
	abstract list(
		projectId: string,
		skillIds: string[],
		skip: number,
		take: number,
	): Promise<{ skills: SkillExtensionEntry[]; nextCursor?: string }>;

	/** The skill of a `skills/get` URI, or `null` when it is not one of `skillIds`. */
	abstract get(
		projectId: string,
		skillIds: string[],
		uri: string,
	): Promise<SkillExtensionEntry | null>;

	/** One file of a skill, or `null` when its skill is not one of `skillIds`. */
	abstract readFile(
		projectId: string,
		skillIds: string[],
		uri: string,
	): Promise<{ skillId: string; isSkillMd: boolean; contents: SkillFileContents } | null>;
}
