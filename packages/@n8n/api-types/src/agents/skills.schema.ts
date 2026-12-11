import { z } from 'zod';
import { optionalSkillTelemetry } from '../skills/skill-telemetry.schema';

import {
	AGENT_SKILL_NAME_MAX_LENGTH,
	agentSkillAvailabilitySchema,
	agentSkillSchema,
	agentSkillShape,
	skillCreateMethodSchema,
} from './agent-skill.schema';
import type { SkillSyncedFrom, SkillSyncState } from '../skills/skill-sources.schema';
import type { AgentSkill } from './types';
import type { ProjectIcon, ProjectType } from '../schemas/project.schema';
import { paginationSchema, publicApiPaginationSchema } from '../dto/pagination/pagination.dto';
import { Z } from '../zod-class';

export const SKILLS_MAX_PAGE_SIZE = 100;
export const MCP_SKILLS_EXTENSION_FLAG = '128_mcp_skills_extension';
export const WORKFLOWS_IN_SKILLS_FLAG = '152_workflows_in_skills';
export const WORKFLOWS_IN_SKILLS_ENABLED_VARIANT = 'variant';
/** Per-user PostHog flag for Skill Sync. Force it on with `N8N_FEATURE_FLAG_OVERRIDES`. */
export const SKILL_SYNC_FLAG = '136_skill_sync';
export const RECOMMENDED_SKILLS_FLAG = '143_recommended_skills';
export const RECOMMENDED_SKILLS_VARIANTS = {
	control: 'control',
	variant: 'variant',
	discovery: 'recommended_skills_and_discovery',
} as const;

export function getRecommendedSkillsTreatment(variant: unknown) {
	return variant === RECOMMENDED_SKILLS_VARIANTS.variant ||
		variant === RECOMMENDED_SKILLS_VARIANTS.discovery
		? variant
		: undefined;
}

/** Optional on purpose: without `take` the caller gets every visible skill. */
const optionalTake = z
	.string()
	.optional()
	.transform((value) => (value === undefined || value === '' ? undefined : Number(value)))
	.refine((value) => value === undefined || (Number.isInteger(value) && value > 0), {
		message: 'Param `take` must be a positive integer',
	})
	.transform((value) => (value === undefined ? undefined : Math.min(value, SKILLS_MAX_PAGE_SIZE)));

/** Who owns a skill: one project, or the instance. */
export const skillScopeSchema = agentSkillAvailabilitySchema;

export type SkillScope = z.infer<typeof skillScopeSchema>;

/**
 * How a skill was created: `ui` on the skills settings page, `agent` from the agent builder or the
 * migration, `mcp` from an MCP client, `assistant` from n8n Assistant, `import` from an
 * n8n package import, `github` by Skill Sync from a GitHub source, `api` from the public API.
 * A synced skill is read-only.
 */
const skillSourceSchema = z.enum(['ui', 'agent', 'mcp', 'assistant', 'import', 'github', 'api']);

export type SkillSource = z.infer<typeof skillSourceSchema>;

/** The user who created a skill, as the settings list names them. */
export type SkillUserDto = {
	id: string;
	email: string | null;
	firstName: string | null;
	lastName: string | null;
};

/** One row of the skills list. Name and description come from the latest version. */
export type SkillListItem = {
	id: string;
	name: string;
	description: string;
	scope: SkillScope;
	/** The project of a project skill. */
	projectId: string | null;
	projectName: string | null;
	/** Lets the editor name another member's personal project, which it does not list. */
	projectType: ProjectType | null;
	/** The icon of a project skill's project, for the scope badge. */
	projectIcon?: ProjectIcon | null;
	source: SkillSource;
	/** Null when the creator is unknown or the user no longer exists. */
	createdBy: SkillUserDto | null;
	/** Number of the latest version, the one following agents run. */
	latestVersion: number;
	/** Distinct agents that use the skill: draft refs plus published pins. */
	usedByAgents: number;
	availableToAssistant: boolean;
	availableToMCP: boolean;
	canEdit: boolean;
	canDelete: boolean;
	/** Whether the skill is synced and the user may stop syncing it. */
	canStopSyncing: boolean;
	/** The sync state of a synced skill, for its badge. Null for a skill that is not synced. */
	syncState: SkillSyncState | null;
	/** The source that syncs the skill. Null for a skill that no source syncs. */
	sourceId: string | null;
	createdAt: string;
	updatedAt: string;
};

/** A folded or empty source with no skill rows on this page. */
export type SkillListCollapsedSource = {
	sourceId: string;
	/** Where its row goes in `data`: before the skill at this index, or last for `data.length`. */
	index: number;
	/** The skills of the source that match the filters, which its row stands for. */
	skillCount: number;
};

/** The matching skills assigned to a source on this page, including folded skills. */
export type SkillListSourceRange = {
	sourceId: string;
	/** One-based positions within the source. Both ends are included. */
	start: number;
	end: number;
	/** All skills in this source that match the filters. */
	total: number;
};

export type SkillListResponse = {
	/** All matching skills, including the skills of folded sources. Headers do not count. */
	count: number;
	data: SkillListItem[];
	/** Folded and empty sources on this page. Only with `groupBy: 'source'`. */
	collapsedSources?: SkillListCollapsedSource[];
	/** Source ranges on this page. Empty sources have no range. Only with `groupBy: 'source'`. */
	sourceRanges?: SkillListSourceRange[];
	/** The selected page and page count. Only with `groupBy: 'source'`. */
	page?: number;
	pageCount?: number;
};

/** The agents that use a skill, limited to the agents the caller may read. */
export type SkillUsedBy = {
	/** Agents whose draft references the skill. */
	drafts: Array<{
		agentId: string;
		agentName: string;
		projectId: string;
		/** The version the draft runs: the pinned one, else the latest. */
		version: number;
		/** True when the draft ref is pinned to a version. */
		pinned: boolean;
	}>;
	/** Agents with a published version that pins the skill, one row each. */
	pins: Array<{
		agentId: string;
		agentName: string;
		projectId: string;
		/** The skill version the current published version runs. Null when only older ones pin it. */
		version: number | null;
	}>;
	/** Agents in projects the caller may not read. */
	hiddenAgents: number;
};

/** One skill with the content of its latest version. */
export type SkillDetail = SkillListItem & {
	skill: AgentSkill;
	/** Hash of `skill`. Send it back as `baseSkillHash` so a save cannot overwrite a newer version. */
	skillHash: string;
	usedBy: SkillUsedBy;
	/** Set for a synced skill: its content is read-only and changes only in its source. */
	syncedFrom: SkillSyncedFrom | null;
};

export type SkillSaveResponse = {
	id: string;
	versionId: string;
	version: number;
	/** False when the content matched the latest version and nothing was saved. */
	created: boolean;
	/** The content of the latest version after the save. */
	skill: AgentSkill;
	skillHash: string;
};

/** User text and an automatic explanation. Neither is part of the saved content. */
export type SkillVersionNote = {
	user?: string;
	system?: { type: 'imported' } | { type: 'import-kept-current'; previousVersion: number };
};

/** One saved version of a skill, without its content. */
export type SkillVersionSummary = {
	id: string;
	version: number;
	/** Null when the user is unknown or no longer exists. */
	createdBy: SkillUserDto | null;
	createdAt: string;
	versionNote: SkillVersionNote | null;
};

/** One row of the version list. */
export type SkillVersionListItem = SkillVersionSummary & {
	/** True for the highest version, which agents that follow the skill run. */
	isLatest: boolean;
};

/** One saved version with its content. */
export type SkillVersionDetail = SkillVersionSummary & { skill: AgentSkill };

/** Without `sortBy` the list shows the most recently changed skill first. */
export const SKILLS_SORT_OPTIONS = [
	'name:asc',
	'name:desc',
	'updatedAt:asc',
	'updatedAt:desc',
] as const;

export type SkillSortOption = (typeof SKILLS_SORT_OPTIONS)[number];

/** A comma-separated list of source ids in a query string. */
const sourceIdList = z
	.string()
	.optional()
	.transform((value) => (value ? value.split(',') : undefined))
	.pipe(z.array(z.string().uuid()).optional());

export class ListSkillsQueryDto extends Z.class({
	skip: paginationSchema.skip,
	take: optionalTake,
	search: z.string().trim().max(200).optional(),
	scope: skillScopeSchema.optional(),
	projectId: z.string().max(36).optional(),
	/**
	 * The id of an agent: the skills it uses (a draft ref or a published pin). Not combined
	 * with `attachableTo`.
	 */
	agentId: z.string().max(36).optional(),
	/** The id of the user who created the skill. User ids are UUIDs. */
	createdById: z.string().uuid().optional(),
	/** Comma-separated ids of connected sources. Match any selected source. */
	sourceIds: sourceIdList,
	/**
	 * The id of an agent: the skills it may attach, which are its project's skills and
	 * instance skills. Not combined with `scope`, `projectId` or `agentId`.
	 */
	attachableTo: z.string().max(36).optional(),
	sortBy: z
		.enum(SKILLS_SORT_OPTIONS, {
			message: `sortBy must be one of: ${SKILLS_SORT_OPTIONS.join(', ')}`,
		})
		.optional(),
	/**
	 * `source` puts the sources first, each one a group of its synced skills, and then the skills
	 * that no source syncs. `sortBy` sorts the skills in each group. A name sort orders the sources
	 * by repository. An update sort orders them by their newest skill, or by their oldest skill
	 * when ascending.
	 */
	groupBy: z.enum(['source']).optional(),
	/** Zero-based page. `take` limits skills; source headers do not count. */
	page: z.coerce.number().int().nonnegative().optional(),
	/** Select the page of this visible source, for navigation from the connect dialog. */
	focusSourceId: z.string().uuid().optional(),
	/**
	 * Comma-separated ids of folded sources. Hide their skills but keep their pagination slots.
	 * Only with `groupBy: 'source'`.
	 */
	collapsedSourceIds: sourceIdList,
}) {}

export const SKILL_AGENTS_MAX_PAGE_SIZE = 50;

/** The agents for the agent filter of the skills list, searched by name. */
export class ListSkillAgentsQueryDto extends Z.class({
	search: z.string().trim().max(200).optional(),
	take: z
		.string()
		.optional()
		.transform((value) => (value === undefined || value === '' ? undefined : Number(value)))
		.refine((value) => value === undefined || (Number.isInteger(value) && value > 0), {
			message: 'Param `take` must be a positive integer',
		})
		.transform((value) =>
			Math.min(value ?? SKILL_AGENTS_MAX_PAGE_SIZE, SKILL_AGENTS_MAX_PAGE_SIZE),
		),
}) {}

/** An agent as the agent filter of the skills list names it. */
export type SkillAgentOption = { id: string; name: string };

/**
 * A skill name, trimmed first. A name of only spaces is refused, and padding is not
 * stored, so it cannot make a name look free or show as an untitled row.
 */
const skillNameSchema = z.string().trim().min(1).max(AGENT_SKILL_NAME_MAX_LENGTH);

/**
 * Asks for a name that no skill in the scope has yet, as `/workflows/new` does for a
 * workflow: the requested name, or the same name with the first free number after it.
 */
export class SkillNewNameQueryDto extends Z.class({
	scope: skillScopeSchema,
	/** Required for a project skill, absent otherwise. */
	projectId: z.string().max(36).optional(),
	name: skillNameSchema,
}) {}

export type SkillNewNameResponse = { name: string };

/** The 409 message for a skill name that its scope already holds. The editor matches it. */
export const SKILL_NAME_TAKEN_MESSAGE = 'That name is taken, choose another';

export class CreateSkillDto extends Z.class({
	telemetry: optionalSkillTelemetry,
	scope: skillScopeSchema,
	/** Required for a project skill, absent otherwise. */
	projectId: z.string().max(36).optional(),
	availableToAssistant: z.boolean().optional(),
	/** Skills ignore `allowedTools`, so a create that sends it is refused. */
	skill: agentSkillSchema.omit({ allowedTools: true }).extend({ name: skillNameSchema }),
	availableToMCP: z.boolean().optional(),
	/** For telemetry only. Absent counts as `manual`. */
	method: skillCreateMethodSchema.optional(),
}) {}

/**
 * Saves the next version of a skill. `baseSkillHash` is the `skillHash` the editor
 * started from: a save based on an older version is refused with 409.
 */
export class SaveSkillDto extends Z.class({
	availableToAssistant: z.boolean().optional(),
	name: skillNameSchema.optional(),
	description: agentSkillShape.description.optional(),
	instructions: agentSkillShape.instructions.optional(),
	references: agentSkillShape.references.optional(),
	baseSkillHash: z.string().min(1),
	/**
	 * Moves the skill to the instance or to a project. Refused with 409 when an agent that
	 * uses the skill cannot use it there.
	 */
	scope: skillScopeSchema.optional(),
	/** Required when `scope` is `project`, absent otherwise. */
	projectId: z.string().max(36).optional(),
	availableToMCP: z.boolean().optional(),
}) {}

export class CreateSkillPublicDto extends Z.class(
	{
		name: skillNameSchema,
		description: agentSkillShape.description,
		instructions: agentSkillShape.instructions,
		references: agentSkillShape.references,
		scope: skillScopeSchema,
		projectId: z.string().min(1).max(36).nullable().optional(),
		availableToAssistant: z.boolean().optional(),
		availableToMCP: z.boolean().optional(),
	},
	{ strict: true },
) {}

export class UpdateSkillPublicDto extends Z.class(
	{
		name: skillNameSchema,
		description: agentSkillShape.description,
		instructions: agentSkillShape.instructions,
		references: agentSkillShape.references.unwrap(),
		scope: skillScopeSchema,
		projectId: z.string().min(1).max(36).nullable(),
		availableToAssistant: z.boolean(),
		availableToMCP: z.boolean(),
		skillHash: z.string().min(1),
		id: z.string().optional(),
		source: skillSourceSchema.optional(),
		latestVersion: z.number().optional(),
		createdAt: z.string().optional(),
		updatedAt: z.string().optional(),
	},
	{ strict: true },
) {}

export class ListSkillsPublicQueryDto extends Z.class({
	cursor: z.string().optional(),
	limit: publicApiPaginationSchema.limit,
	projectId: z.string().min(1).optional(),
}) {}

const skillListPublicItemShape = {
	id: z.string(),
	name: z.string(),
	description: z.string(),
	scope: skillScopeSchema,
	projectId: z.string().nullable(),
	source: skillSourceSchema,
	latestVersion: z.number(),
	availableToAssistant: z.boolean(),
	availableToMCP: z.boolean(),
	createdAt: z.string(),
	updatedAt: z.string(),
};

export class SkillListPublicDto extends Z.class({
	data: z.array(z.object(skillListPublicItemShape)),
	nextCursor: z.string().nullable(),
}) {}

export class SkillPublicDto extends Z.class({
	...skillListPublicItemShape,
	instructions: z.string(),
	references: z.array(
		z.object({ path: z.string(), content: z.string(), isBinary: z.literal(true).optional() }),
	),
	skillHash: z.string(),
}) {}
