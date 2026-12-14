import { isSafeObjectKey } from '@n8n/api-types';
import path from 'node:path';
import { z } from 'zod';

import { FORMAT_VERSION } from './constants';
import { packageRequirementsSchema } from './requirements.schema';

export const manifestEntrySchema = z.object({
	// Imported entities keep this id, so it follows the same rule as REST-created workflows.
	id: z.string().min(1).refine(isSafeObjectKey, 'Invalid entry id'),
	name: z.string(),
	// Scope filters compare prefixes before readers resolve paths.
	// Canonical targets keep both steps consistent for every entity type.
	target: z
		.string()
		.min(1)
		.refine(
			(target) =>
				!path.win32.isAbsolute(target) &&
				!target.includes('\\') &&
				target.split('/').every((segment) => !['', '.', '..'].includes(segment)),
			'Package target must be a canonical relative path',
		),
});

export const workflowManifestEntrySchema = manifestEntrySchema.extend({
	isArchived: z.boolean().prefault(false),
});

type ManifestEntryList = Array<z.infer<typeof manifestEntrySchema>>;

function assertNoDuplicateIds(
	entries: ManifestEntryList | undefined,
	label: string,
	ctx: z.RefinementCtx,
) {
	if (!entries) return;
	const seen = new Set<string>();
	for (const entry of entries) {
		if (seen.has(entry.id)) {
			ctx.addIssue({
				code: 'custom',
				message: `Duplicate ${label} id in manifest: ${entry.id}`,
			});
		}
		seen.add(entry.id);
	}
}

<<<<<<< HEAD
=======
const manifestFieldsSchema = z.object({
	packageFormatVersion: z.enum([
		FORMAT_VERSION,
		EXTENDED_FORMAT_VERSION,
		SKILL_SNAPSHOT_FORMAT_VERSION,
	]),
	preferences: z.array(manifestEntrySchema.extend({ id: z.guid() })).optional(),
	sourceN8nVersion: z.string().min(1),
	sourceId: z.string().min(1),
	workflows: z.array(workflowManifestEntrySchema).optional(),
	agents: z.array(manifestEntrySchema).optional(),
	skills: z.array(manifestEntrySchema).optional(),
	selectedSkillIds: z.array(z.string().min(1)).optional(),
	folders: z.array(manifestEntrySchema).optional(),
	projects: z.array(manifestEntrySchema).optional(),
	credentials: z.array(manifestEntrySchema).optional(),
	dataTables: z.array(manifestEntrySchema).optional(),
	variables: z.array(manifestEntrySchema).optional(),
	tags: z.array(manifestEntrySchema).optional(),
	requirements: packageRequirementsSchema.optional(),
});

function validateManifest(manifest: z.infer<typeof manifestFieldsSchema>, ctx: z.RefinementCtx) {
	assertNoDuplicateIds(manifest.preferences, 'Preference', ctx);
	if (manifest.preferences !== undefined && manifest.packageFormatVersion === FORMAT_VERSION) {
		ctx.addIssue({
			code: 'custom',
			message: `Preferences require package format ${EXTENDED_FORMAT_VERSION}.`,
		});
	}
	if (manifest.selectedSkillIds !== undefined) {
		const ids = new Set(manifest.skills?.map(({ id }) => id));
		if (
			manifest.packageFormatVersion === FORMAT_VERSION ||
			manifest.selectedSkillIds.some((id) => !ids.has(id))
		) {
			ctx.addIssue({
				code: 'custom',
				message: 'Explicit Skill selection requires format 2 or later and matching Skill entries',
			});
		}
	}
	if (
		manifest.packageFormatVersion !== FORMAT_VERSION &&
		manifest.skills !== undefined &&
		!manifest.agents?.length &&
		manifest.selectedSkillIds === undefined
	) {
		ctx.addIssue({
			code: 'custom',
			message: `Skills without an Agent require an explicit selectedSkillIds array in format ${manifest.packageFormatVersion}.`,
		});
	}
	assertNoDuplicateIds(manifest.workflows, 'workflow', ctx);
	assertNoDuplicateIds(manifest.agents, 'Agent', ctx);
	assertNoDuplicateIds(manifest.skills, 'skill', ctx);
	assertNoDuplicateIds(manifest.folders, 'folder', ctx);
	assertNoDuplicateIds(manifest.projects, 'project', ctx);
	assertNoDuplicateIds(manifest.credentials, 'credential', ctx);
	assertNoDuplicateIds(manifest.dataTables, 'data table', ctx);
	assertNoDuplicateIds(manifest.variables, 'variable', ctx);
	assertNoDuplicateIds(manifest.tags, 'tag', ctx);
}

>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
export const packageManifestSchema = z
	.object({
		packageFormatVersion: z.literal(FORMAT_VERSION),
		sourceN8nVersion: z.string().min(1),
		sourceId: z.string().min(1),
		workflows: z.array(workflowManifestEntrySchema).optional(),
		agents: z.array(manifestEntrySchema).optional(),
		skills: z.array(manifestEntrySchema).optional(),
		folders: z.array(manifestEntrySchema).optional(),
		projects: z.array(manifestEntrySchema).optional(),
		credentials: z.array(manifestEntrySchema).optional(),
		dataTables: z.array(manifestEntrySchema).optional(),
		variables: z.array(manifestEntrySchema).optional(),
		tags: z.array(manifestEntrySchema).optional(),
		requirements: packageRequirementsSchema.optional(),
	})
	.superRefine((manifest, ctx) => {
		assertNoDuplicateIds(manifest.workflows, 'workflow', ctx);
		assertNoDuplicateIds(manifest.agents, 'Agent', ctx);
		assertNoDuplicateIds(manifest.skills, 'skill', ctx);
		assertNoDuplicateIds(manifest.folders, 'folder', ctx);
		assertNoDuplicateIds(manifest.projects, 'project', ctx);
		assertNoDuplicateIds(manifest.credentials, 'credential', ctx);
		assertNoDuplicateIds(manifest.dataTables, 'data table', ctx);
		assertNoDuplicateIds(manifest.variables, 'variable', ctx);
		assertNoDuplicateIds(manifest.tags, 'tag', ctx);
	});

export type ManifestEntry = z.infer<typeof manifestEntrySchema>;
export type WorkflowManifestEntry = z.infer<typeof workflowManifestEntrySchema>;
export type PackageManifest = z.infer<typeof packageManifestSchema>;
