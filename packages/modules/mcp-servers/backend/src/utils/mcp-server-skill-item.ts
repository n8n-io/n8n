import { isRecord } from '@n8n/utils/is-record';

/**
 * The value of the tool name column for a skill row. The unique index on the server and the
 * tool name then refuses the same skill twice. A tool name has no `:`, so no tool takes it.
 */
export function skillItemKey(skillId: string): string {
	return `skill:${skillId}`;
}

/** The `toolData` of a skill row: the skill name at the add, for a skill that is gone. */
export function skillItemData(name: string): Record<string, unknown> {
	return { skillName: name };
}

export function storedSkillName(toolData: unknown, skillId: string): string {
	return isRecord(toolData) && typeof toolData.skillName === 'string'
		? toolData.skillName
		: skillId;
}
