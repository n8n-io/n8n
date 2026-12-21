import { z } from 'zod';

import { exportPackageRequestFieldDocs } from './export-package-request.openapi';
import { Z } from '../../zod-class';

export class ExportPackageRequestDto extends Z.class(
	{
		preferenceIds: z
			.array(z.guid())
			.min(1)
			.max(300)
			.optional()
			.meta(exportPackageRequestFieldDocs.preferenceIds),
		includePreferences: z
			.boolean()
			.optional()
			.meta(exportPackageRequestFieldDocs.includePreferences),
		skillIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.meta(exportPackageRequestFieldDocs.skillIds),
		includeSkills: z.boolean().optional().meta(exportPackageRequestFieldDocs.includeSkills),
		includeSkillAvailability: z
			.boolean()
			.optional()
			.meta(exportPackageRequestFieldDocs.includeSkillAvailability),
		agentIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.meta(exportPackageRequestFieldDocs.agentIds),
		workflowIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.meta(exportPackageRequestFieldDocs.workflowIds),
		folderIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.meta(exportPackageRequestFieldDocs.folderIds),
		projectIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.meta(exportPackageRequestFieldDocs.projectIds),
		includeVariableValues: z
			.boolean()
			.prefault(true)
			.meta(exportPackageRequestFieldDocs.includeVariableValues),
		includeTags: z.boolean().prefault(true).meta(exportPackageRequestFieldDocs.includeTags),
		includeCustomFieldUserValues: z
			.boolean()
			.prefault(false)
			.meta(exportPackageRequestFieldDocs.includeCustomFieldUserValues),
		dependencyPolicy: z
			.enum(['fail', 'reference-only', 'include-in-package'])

			.prefault('fail')
			.meta(exportPackageRequestFieldDocs.dependencyPolicy),
		versionPolicy: z
			.enum(['published-strict', 'prefer-published', 'ignore-unpublished', 'latest'])

			.prefault('latest')
			.meta(exportPackageRequestFieldDocs.versionPolicy),
		credentialExportPolicy: z
			.enum(['expression-values-only', 'expressions-and-settings', 'no-values'])

			.prefault('expression-values-only')
			.meta(exportPackageRequestFieldDocs.credentialExportPolicy),
		includeArchived: z
			.boolean()
			.prefault(false)
			.meta(exportPackageRequestFieldDocs.includeArchived),
	},
	{ strict: true },
) {}
