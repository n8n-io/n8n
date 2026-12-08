import { z } from 'zod';

import '../../openapi-extend';
import { exportPackageRequestFieldDocs } from './export-package-request.openapi';
import { Z } from '../../zod-class';

export class ExportPackageRequestDto extends Z.class(
	{
		preferenceIds: z
			.array(z.string().uuid())
			.min(1)
			.max(300)
			.optional()
			.openapi(exportPackageRequestFieldDocs.preferenceIds),
		includePreferences: z
			.boolean()
			.optional()
			.openapi(exportPackageRequestFieldDocs.includePreferences),
		skillIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.openapi(exportPackageRequestFieldDocs.skillIds),
		includeSkills: z.boolean().optional().openapi(exportPackageRequestFieldDocs.includeSkills),
		agentIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.openapi(exportPackageRequestFieldDocs.agentIds),
		workflowIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.openapi(exportPackageRequestFieldDocs.workflowIds),
		folderIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.openapi(exportPackageRequestFieldDocs.folderIds),
		projectIds: z
			.array(z.string().trim().min(1))
			.min(1)
			.max(300)
			.optional()
			.openapi(exportPackageRequestFieldDocs.projectIds),
		includeVariableValues: z
			.boolean()
			.default(true)
			.openapi(exportPackageRequestFieldDocs.includeVariableValues),
		includeTags: z.boolean().default(true).openapi(exportPackageRequestFieldDocs.includeTags),
		dependencyPolicy: z
			.enum(['fail', 'reference-only', 'include-in-package'])
			.optional()
			.default('fail')
			.openapi(exportPackageRequestFieldDocs.dependencyPolicy),
		versionPolicy: z
			.enum(['published-strict', 'prefer-published', 'ignore-unpublished', 'latest'])
			.optional()
			.default('latest')
			.openapi(exportPackageRequestFieldDocs.versionPolicy),
		credentialExportPolicy: z
			.enum(['expression-values-only', 'expressions-and-settings', 'no-values'])
			.optional()
			.default('expression-values-only')
			.openapi(exportPackageRequestFieldDocs.credentialExportPolicy),
		includeArchived: z
			.boolean()
			.default(false)
			.openapi(exportPackageRequestFieldDocs.includeArchived),
		includeUserReferences: z
			.boolean()
			.default(false)
			.openapi(exportPackageRequestFieldDocs.includeUserReferences),
	},
	{ strict: true },
) {}
