import type { SourceControlledFile } from '@n8n/api-types';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

import type { PublicApiCaller } from '@/public-api/public-api-client';

import type { StatusExportableCredential } from './exportable-credential';
import type { ExportableDataTable, StatusExportableDataTable } from './exportable-data-table';
import type { ExportableFolder } from './exportable-folders';
import type { ExportableProjectWithFileName } from './exportable-project';
import type { ExportableTagEntity, ExportableWorkflowTagMapping } from './exportable-tags';
import type { ExportableVariable } from './exportable-variable';
import type { SourceControlWorkflowVersionId } from './source-control-workflow-version-id';

export interface SourceControlGetStatusVerboseResult {
	wfRemoteVersionIds: SourceControlWorkflowVersionId[];
	wfLocalVersionIds: SourceControlWorkflowVersionId[];
	wfMissingInLocal: SourceControlWorkflowVersionId[];
	wfMissingInRemote: SourceControlWorkflowVersionId[];
	wfModifiedInEither: SourceControlWorkflowVersionId[];
	credMissingInLocal: StatusExportableCredential[];
	credMissingInRemote: StatusExportableCredential[];
	credModifiedInEither: StatusExportableCredential[];
	varMissingInLocal: ExportableVariable[];
	varMissingInRemote: ExportableVariable[];
	varModifiedInEither: ExportableVariable[];
	dtMissingInLocal: ExportableDataTable[];
	dtMissingInRemote: StatusExportableDataTable[];
	dtModifiedInEither: Array<ExportableDataTable | StatusExportableDataTable>;
	tagsMissingInLocal: ExportableTagEntity[];
	tagsMissingInRemote: ExportableTagEntity[];
	tagsModifiedInEither: ExportableTagEntity[];
	mappingsMissingInLocal: ExportableWorkflowTagMapping[];
	mappingsMissingInRemote: ExportableWorkflowTagMapping[];
	foldersMissingInLocal: ExportableFolder[];
	foldersMissingInRemote: ExportableFolder[];
	foldersModifiedInEither: ExportableFolder[];
	projectsRemote: ExportableProjectWithFileName[];
	projectsLocal: ExportableProjectWithFileName[];
	projectsMissingInLocal: ExportableProjectWithFileName[];
	projectsMissingInRemote: ExportableProjectWithFileName[];
	projectsModifiedInEither: ExportableProjectWithFileName[];
	sourceControlledFiles: SourceControlledFile[];
}

function booleanFromString(value: string | boolean | undefined): boolean | undefined {
	if (typeof value === 'boolean') {
		return value;
	}
	if (value === undefined || value === '' || (value !== 'true' && value !== 'false')) {
		return undefined;
	}
	return value === 'true';
}

export class SourceControlGetStatus {
	@IsString()
	@IsOptional()
	direction: 'push' | 'pull';

	@IsBoolean()
	@IsOptional()
	preferLocalVersion: boolean;

	@IsBoolean()
	@IsOptional()
	verbose: boolean;

	publicApi?: PublicApiCaller;
	apiKeyScopes?: string[];

	constructor(values: {
		direction: 'push' | 'pull';
		preferLocalVersion: string | boolean | undefined;
		verbose: string | boolean | undefined;
	}) {
		this.direction = values.direction || 'push';
		this.preferLocalVersion = booleanFromString(values.preferLocalVersion) ?? true;
		this.verbose = booleanFromString(values.verbose) || false;
		// Never read from `values`, an untrusted query parameter must not be propagated through.
		this.publicApi = false;
	}
}
