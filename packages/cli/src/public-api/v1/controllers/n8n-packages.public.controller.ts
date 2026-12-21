import {
	ExportPackageRequestDto,
	ImportBlockedErrorDto,
	ImportPackageRequestDto,
	ImportPackageSelectionRequestDto,
	ImportResultDto,
} from '@n8n/api-types';
import { EventService, loginOf } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type { AuthenticatedRequest } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Post,
	PublicApiController,
	type BinaryResult,
} from '@n8n/decorators';
import { BadRequestError, ForbiddenError, UserError } from '@n8n/errors';
import type { Response } from 'express';

import {
	PackageEntityAccessDeniedError,
	PackageEntityNotFoundError,
} from '@/modules/n8n-packages/entities/package-export.errors';
import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import type { ExportPackageResult, ImportResult } from '@/modules/n8n-packages/n8n-packages.types';
import { classifyPackageFailure } from '@/modules/n8n-packages/package-failure-classifier';
import {
	IMPORT_PACKAGE_FIELD_SIZE_BYTES,
	IMPORT_PACKAGE_MAX_PARTS,
	IMPORT_PACKAGE_SELECTION_MAX_PARTS,
} from '@/modules/n8n-packages/utils/import-package-upload';
import type { PublicApiRequest } from '@/public-api/public-api-client';

import {
	EXPORT_200_DESCRIPTION,
	EXPORT_422_DESCRIPTION,
	EXPORT_COUNTS_HEADER_DESCRIPTION,
	EXPORT_DESCRIPTION,
	EXPORT_SUMMARY,
	IMPORT_409_DESCRIPTION,
	IMPORT_422_DESCRIPTION,
	IMPORT_DESCRIPTION,
	IMPORT_SELECTION_409_DESCRIPTION,
	IMPORT_SELECTION_422_DESCRIPTION,
	IMPORT_SELECTION_DESCRIPTION,
	IMPORT_SELECTION_SUMMARY,
	IMPORT_SUMMARY,
	PACKAGE_TAGS,
} from './openapi/n8n-packages.openapi';

const EXPORT_COUNTS_HEADER = 'X-N8n-Export-Counts';

function uploadLimits(maxParts: number) {
	const maxFileSizeBytes = Container.get(GlobalConfig).endpoints.payloadSizeMax * 1024 * 1024;
	return {
		fileSize: maxFileSizeBytes,
		files: 1,
		parts: maxParts,
		fieldSize: IMPORT_PACKAGE_FIELD_SIZE_BYTES,
	};
}

function assertPackageExportApiKeyScopes(
	apiKeyScopes: string[] | undefined,
	agentIds: string[],
	workflowIds: string[],
	folderIds: string[],
	projectIds: string[],
	preferenceIds: string[],
	includePreferences: boolean,
	skillIds: string[],
	includeSkills: boolean,
): string[] {
	if (!apiKeyScopes) {
		throw new ForbiddenError('Forbidden');
	}

	const requiredScopes: string[] = [];
	if (preferenceIds.length > 0 || includePreferences) requiredScopes.push('aiPreference:export');
	if (skillIds.length || includeSkills) requiredScopes.push('skill:export');
	if (agentIds.length > 0) {
		requiredScopes.push('agent:export');
	}
	// Folders are exported as a workflow-organization concern, so they share the workflow:export scope.
	if (workflowIds.length > 0 || folderIds.length > 0) {
		requiredScopes.push('workflow:export');
	}
	if (projectIds.length > 0) {
		requiredScopes.push('project:export');
	}

	for (const scope of requiredScopes) {
		if (!apiKeyScopes.includes(scope)) {
			throw new ForbiddenError('Forbidden');
		}
	}

	return apiKeyScopes;
}

@PublicApiController('/n8n-packages')
export class N8nPackagesPublicController {
	constructor(
		private readonly n8nPackagesService: N8nPackagesService,
		private readonly eventService: EventService,
	) {}

	@Post('/import')
	@ApiKeyScope({
		anyOf: ['workflow:import', 'agent:import', 'aiPreference:import', 'skill:import'],
	})
	@ApiSummary(IMPORT_SUMMARY)
	@ApiDescription(IMPORT_DESCRIPTION)
	@ApiTags(PACKAGE_TAGS)
	@ApiResponse(200, ImportResultDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { dto: ImportBlockedErrorDto, description: IMPORT_409_DESCRIPTION })
	@ApiErrorResponse(422, { dto: ImportBlockedErrorDto, description: IMPORT_422_DESCRIPTION })
	@ApiErrorResponse(500, { dto: ImportBlockedErrorDto })
	async importPackage(
		req: PublicApiRequest,
		_res: Response,
		@Body({
			mediaType: 'multipart/form-data',
			uploadLimits: () => uploadLimits(IMPORT_PACKAGE_MAX_PARTS),
		})
		body: ImportPackageRequestDto,
	): Promise<ImportResult> {
		const { package: file, bindings, projectId, folderId, ...policies } = body;

		try {
			return await this.n8nPackagesService.importPackage({
				user: req.user,
				ctx: req.ctx,
				apiKeyScopes: req.tokenGrant?.apiKeyScopes,
				publicApi: req.publicApiClient,
				projectId,
				folderId,
				bindings: {
					credentials: new Map(Object.entries(bindings.credentials ?? {})),
				},
				packageBuffer: Buffer.from(file.buffer),
				...policies,
			});
		} catch (error) {
			this.eventService.emit('n8n-package-import-failed', {
				user: req.user,
				reason: classifyPackageFailure(error),
				...(projectId ? { projectId } : {}),
				...(folderId ? { folderId } : {}),
				...loginOf(req.ctx),
			});
			throw error;
		}
	}

	@Post('/import-selection')
	@ApiKeyScope({ anyOf: ['workflow:import', 'aiPreference:import', 'skill:import'] })
	@ApiSummary(IMPORT_SELECTION_SUMMARY)
	@ApiDescription(IMPORT_SELECTION_DESCRIPTION)
	@ApiTags(PACKAGE_TAGS)
	@ApiResponse(200, ImportResultDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, {
		dto: ImportBlockedErrorDto,
		description: IMPORT_SELECTION_409_DESCRIPTION,
	})
	@ApiErrorResponse(422, {
		dto: ImportBlockedErrorDto,
		description: IMPORT_SELECTION_422_DESCRIPTION,
	})
	@ApiErrorResponse(500, { dto: ImportBlockedErrorDto })
	async importPackageSelection(
		req: PublicApiRequest,
		_res: Response,
		@Body({
			mediaType: 'multipart/form-data',
			uploadLimits: () => uploadLimits(IMPORT_PACKAGE_SELECTION_MAX_PARTS),
		})
		body: ImportPackageSelectionRequestDto,
	): Promise<ImportResult> {
		const {
			package: file,
			selectedProjectId,
			selectedWorkflowIds,
			selectedSkillIds,
			deletedSkillIds,
			deletedWorkflowIds,
			selectedPreferenceIds,
			deletedPreferenceIds,
			...policies
		} = body;

		try {
			return await this.n8nPackagesService.importPackageSelection(
				{
					user: req.user,
					ctx: req.ctx,
					apiKeyScopes: req.tokenGrant?.apiKeyScopes,
					publicApi: req.publicApiClient,
					packageBuffer: Buffer.from(file.buffer),
					...policies,
				},
				{
					selectedProjectId,
					selectedWorkflowIds,
					selectedSkillIds,
					deletedSkillIds,
					deletedWorkflowIds,
					selectedPreferenceIds,
					deletedPreferenceIds,
				},
			);
		} catch (error) {
			this.eventService.emit('n8n-package-import-failed', {
				user: req.user,
				reason: classifyPackageFailure(error),
				...loginOf(req.ctx),
			});
			throw error;
		}
	}

	@Post('/export')
	@ApiKeyScope({
		anyOf: [
			'project:export',
			'workflow:export',
			'agent:export',
			'aiPreference:export',
			'skill:export',
		],
	})
	@ApiSummary(EXPORT_SUMMARY)
	@ApiDescription(EXPORT_DESCRIPTION)
	@ApiTags(PACKAGE_TAGS)
	@ApiResponse(200, {
		mediaType: 'application/gzip',
		description: EXPORT_200_DESCRIPTION,
		headers: { [EXPORT_COUNTS_HEADER]: { description: EXPORT_COUNTS_HEADER_DESCRIPTION } },
	})
	@ApiErrorResponse(404)
	@ApiErrorResponse(422, { description: EXPORT_422_DESCRIPTION })
	async exportPackage(
		req: AuthenticatedRequest,
		_res: Response,
		@Body({ required: true }) body: ExportPackageRequestDto,
	): Promise<BinaryResult> {
		const {
			agentIds = [],
			workflowIds = [],
			folderIds = [],
			projectIds = [],
			skillIds = [],
			includeSkills = false,
		} = body;

		let exportResult: ExportPackageResult;

		try {
			const hasLooseSelection = [agentIds, workflowIds, folderIds].some((ids) => ids.length > 0);
			if (projectIds.length > 0 && hasLooseSelection) {
				throw new BadRequestError(
					'Provide either agentIds/workflowIds/folderIds or projectIds, not both',
				);
			}

			if (includeSkills && !projectIds.length)
				throw new BadRequestError('includeSkills requires projectIds.');
			if (
				!hasLooseSelection &&
				projectIds.length === 0 &&
				skillIds.length === 0 &&
				!body.preferenceIds?.length
			) {
				throw new BadRequestError(
					'At least one skillId, agentId, workflowId, folderId, projectId, or preferenceId is required',
				);
			}

			const apiKeyScopes = assertPackageExportApiKeyScopes(
				req.tokenGrant?.apiKeyScopes,
				agentIds,
				workflowIds,
				folderIds,
				projectIds,
				body.preferenceIds ?? [],
				body.includePreferences ?? false,
				skillIds,
				includeSkills,
			);

			exportResult = await this.n8nPackagesService.exportPackage({
				user: req.user,
				ctx: req.ctx,
				agentIds,
				skillIds,
				includeSkills,
				includeSkillAvailability: body.includeSkillAvailability,
				workflowIds,
				folderIds,
				projectIds,
				preferenceIds: body.preferenceIds,
				includePreferences: body.includePreferences,
				includeVariableValues: body.includeVariableValues,
				canExportVariableValues: apiKeyScopes.includes('variable:list'),
				includeTags: body.includeTags,
				includeCustomFieldUserValues: body.includeCustomFieldUserValues,
				dependencyPolicy: body.dependencyPolicy,
				versionPolicy: body.versionPolicy,
				credentialExportPolicy: body.credentialExportPolicy,
				includeArchived: body.includeArchived,
			});
		} catch (error) {
			this.eventService.emit('n8n-package-export-failed', {
				user: req.user,
				reason: classifyPackageFailure(error),
				...(agentIds.length ? { agentIds } : {}),
				...(workflowIds.length ? { workflowIds } : {}),
				...(folderIds.length ? { folderIds } : {}),
				...(projectIds.length ? { projectIds } : {}),
				...loginOf(req.ctx),
			});

			if (
				error instanceof PackageEntityAccessDeniedError ||
				error instanceof PackageEntityNotFoundError
			) {
				throw new UserError(error.message, { description: error.description });
			}
			throw error;
		}

		return {
			body: exportResult.stream,
			headers: {
				'Content-Disposition': 'attachment; filename="export.n8np"',
				[EXPORT_COUNTS_HEADER]: JSON.stringify(exportResult.counts),
				// Cross-origin browser clients can only read the counts header if it is exposed.
				'Access-Control-Expose-Headers': EXPORT_COUNTS_HEADER,
			},
		};
	}
}
