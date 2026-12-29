import { ModuleRegistry } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';

import { DataTableService } from '@n8n/backend-module-data-table';

import { DataTableSerializer } from './data-table.serializer';
import type { DataTableRequirement } from './data-table.types';
import { projectScopedDirectory, writeManifestEntry } from '../../io/manifest-entry';
import type { PackageWriter } from '../../io/package-writer';
import type { ManifestEntry } from '../../spec/manifest.schema';
import type { PackageDataTableRequirement } from '../../spec/requirements.schema';
import { groupRequirementUsage } from '../requirement-source';

export interface DataTableExportRequest {
	user: User;
	requirements: DataTableRequirement[];
	writer: PackageWriter;
	projectTargetsById?: Map<string, string>;
	/** See `ExportPackageRequest.keepMissingDataTableReferences`. */
	keepMissingDataTableReferences?: boolean;
}

export interface DataTableExportResult {
	entries: ManifestEntry[];
	requirements: PackageDataTableRequirement[];
}

@Service()
export class DataTableExporter {
	constructor(
		private readonly dataTableService: DataTableService,
		private readonly dataTableSerializer: DataTableSerializer,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	async export(request: DataTableExportRequest): Promise<DataTableExportResult> {
		if (request.requirements.length === 0) {
			return { entries: [], requirements: [] };
		}

		if (!this.moduleRegistry.isActive('data-table')) {
			throw new UserError(
				'The package uses data tables, but the data-table module is disabled on this instance.',
			);
		}

		const usageById = groupRequirementUsage(request.requirements, ({ dataTableId }) => dataTableId);
		const requestedIds = [...usageById.keys()];

		const dataTables = await this.dataTableService.findDataTablesByIdsForUser(
			requestedIds,
			request.user,
			['dataTable:read'],
		);

		const foundIds = new Set(dataTables.map(({ id }) => id));
		const missingIds = requestedIds.filter((id) => !foundIds.has(id));
		if (!request.keepMissingDataTableReferences) this.assertNoneMissing(missingIds);

		const entries: ManifestEntry[] = [];
		const requirements: PackageDataTableRequirement[] = [];

		for (const dataTable of dataTables) {
			entries.push(
				await writeManifestEntry(
					request.writer,
					'dataTables',
					projectScopedDirectory('dataTables', dataTable.projectId, request.projectTargetsById),
					dataTable,
					this.dataTableSerializer.serialize(dataTable),
				),
			);
			requirements.push({
				id: dataTable.id,
				name: dataTable.name,
				usedBy: usageById.get(dataTable.id)?.usedBy ?? [],
			});
		}

		for (const id of missingIds) {
			requirements.push({ id, name: id, usedBy: usageById.get(id)?.usedBy ?? [] });
		}

		return { entries, requirements };
	}

	private assertNoneMissing(missingDataTableIds: string[]) {
		if (missingDataTableIds.length > 0) {
			const displayedDataTableIds = missingDataTableIds.slice(0, 20);
			const omittedCount = missingDataTableIds.length - displayedDataTableIds.length;

			throw new UserError(
				`${missingDataTableIds.length} data table(s) not found or not accessible. Export aborted.`,
				{
					description: `Missing data table IDs: ${displayedDataTableIds.join(', ')}${
						omittedCount > 0 ? `, and ${omittedCount} more` : ''
					}`,
				},
			);
		}
	}
}
