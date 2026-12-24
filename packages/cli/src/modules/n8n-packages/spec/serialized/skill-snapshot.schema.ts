import { agentSkillSchema } from '@n8n/api-types';
import { z } from 'zod';

import { skillIdSchema, type SkillPlacement } from './skill.schema';

export const snapshotVersionIdSchema = z.guid().toLowerCase();

export const serializedSkillSnapshotSchema = z
	.object({
		versionId: snapshotVersionIdSchema,
		skill: agentSkillSchema.omit({ allowedTools: true }).extend({
			name: agentSkillSchema.shape.name.refine(
				(name) => name.trim().length > 0 && name === name.trim(),
				'Snapshot names must not have leading or trailing whitespace',
			),
		}),
		frontmatter: z.record(z.string(), z.unknown()).nullable(),
	})
	.strict();

export const skillContentSchema = z.strictObject({
	snapshots: z.array(serializedSkillSnapshotSchema).min(1),
});
export const skillMetadataSchema = z
	.object({
		id: skillIdSchema,
		currentVersionId: snapshotVersionIdSchema.optional(),
		// Only an export with `includeSkillAvailability` writes these. Without them, an import
		// keeps the destination values.
		availableToAssistant: z.boolean().optional(),
		availableToMCP: z.boolean().optional(),
	})
	.strict();

export const serializedVersionedSkillSchema = skillMetadataSchema
	.extend(skillContentSchema.shape)
	.superRefine((skill, ctx) => {
		const ids = new Set<string>();
		for (const [index, snapshot] of skill.snapshots.entries()) {
			if (ids.has(snapshot.versionId)) {
				ctx.addIssue({
					code: 'custom',
					path: ['snapshots', index, 'versionId'],
					message: 'Snapshot identities must be unique within a Skill',
				});
			}
			ids.add(snapshot.versionId);
		}
		if (skill.currentVersionId && !ids.has(skill.currentVersionId)) {
			ctx.addIssue({
				code: 'custom',
				path: ['currentVersionId'],
				message: 'The current snapshot must be included in the Skill',
			});
		}
	});

/** versionId is originVersionId ?? id, matched within the destination Skill. */
export type SerializedSkillSnapshot = z.infer<typeof serializedSkillSnapshotSchema>;
/** Followers and direct selections need currentVersionId. Pins alone do not. */
export type SerializedSkillFiles = z.infer<typeof serializedVersionedSkillSchema>;
export type SerializedVersionedSkill = SerializedSkillFiles & SkillPlacement;

/** A package with only pinned references has no current snapshot. */
export function packageSkillName({
	snapshots,
	currentVersionId,
}: Pick<SerializedVersionedSkill, 'snapshots' | 'currentVersionId'>): string {
	const current = snapshots.find(({ versionId }) => versionId === currentVersionId);
	return (current ?? snapshots[0]).skill.name;
}
