import { agentSkillSchema } from '@n8n/api-types';
import { z } from 'zod';

import { serializedSkillSchema } from './skill.schema';

/** Portable identity: the source version's originVersionId, or its id when native. */
export const snapshotVersionIdSchema = z
	.string()
	.uuid()
	.transform((id) => id.toLowerCase());

export const serializedSkillSnapshotSchema = z
	.object({
		versionId: snapshotVersionIdSchema,
		skill: agentSkillSchema.omit({ allowedTools: true }).extend({
			// Do not change immutable content during validation.
			name: agentSkillSchema.shape.name.refine(
				(name) => name.trim().length > 0 && name === name.trim(),
				'Snapshot names must not have leading or trailing whitespace',
			),
		}),
		frontmatter: serializedSkillSchema.shape.frontmatter,
	})
	.strict();

export const serializedVersionedSkillSchema = serializedSkillSchema
	.pick({ id: true, scope: true })
	.extend({
		/** Required for followers and direct selection. Pin-only exports can omit it. */
		currentVersionId: snapshotVersionIdSchema.optional(),
		snapshots: z.array(serializedSkillSnapshotSchema).min(1),
	})
	.strict()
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

export type SerializedSkillSnapshot = z.infer<typeof serializedSkillSnapshotSchema>;
export type SerializedVersionedSkill = z.infer<typeof serializedVersionedSkillSchema>;
