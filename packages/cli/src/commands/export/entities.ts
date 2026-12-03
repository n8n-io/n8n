import { safeJoinPath } from '@n8n/backend-common';
import { Command } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { BINARY_ENCODINGS } from '@/services/entity-archive-binary';
import { ExportService } from '@/services/export.service';

import { BaseCommand } from '../base-command';

const flagsSchema = z.object({
	outputDir: z
		.string()
		.describe('Output directory path')
		.default(safeJoinPath(__dirname, './outputs')),
	includeExecutionHistoryDataTables: z.coerce
		.boolean()
		.describe(
			'Include execution history data tables, these are excluded by default as they can be very large',
		)
		.default(false),
	includeDataTableRows: z.coerce
		.boolean()
		.describe(
			'Include user-data table row contents. When false, only the data-table schemas (registry rows) are exported.',
		)
		.default(true),
	binaryEncoding: z
		.enum(BINARY_ENCODINGS)
		.describe(
			'Encoding of binary columns. base64 makes smaller archives and exports values of up to 200 MiB instead of 64 MiB.',
		)
		.default('buffer'),
	keyFile: z
		.string()
		.describe('Optional path to a file containing a custom encryption key')
		.optional(),
});

@Command({
	name: 'export:entities',
	description: 'Export database entities to JSON files',
	examples: [
		'',
		'--outputDir=./exports',
		'--outputDir=/path/to/backup',
		'--includeExecutionHistoryDataTables=true',
		'--includeDataTableRows=false',
		'--binaryEncoding=base64',
		'--keyFile=/path/to/key.txt',
		'--outputDir=./exports --keyFile=/path/to/key.txt',
	],
	flagsSchema,
})
export class ExportEntitiesCommand extends BaseCommand<z.infer<typeof flagsSchema>> {
	async run() {
		const outputDir = this.flags.outputDir;
		const excludedDataTables = new Set<string>();
		const keyFilePath = this.flags.keyFile ? safeJoinPath(this.flags.keyFile) : undefined;

		if (!this.flags.includeExecutionHistoryDataTables) {
			excludedDataTables.add('execution_annotation_tags');
			excludedDataTables.add('execution_annotation_tags_v2');
			excludedDataTables.add('execution_annotations');
			excludedDataTables.add('execution_annotations_v2');
			excludedDataTables.add('execution_data');
			excludedDataTables.add('execution_entity');
			excludedDataTables.add('execution_metadata');
		}

		await Container.get(ExportService).exportEntities(outputDir, excludedDataTables, keyFilePath, {
			includeDataTableRows: this.flags.includeDataTableRows,
			binaryEncoding: this.flags.binaryEncoding,
		});
	}

	catch(error: Error) {
		this.logger.error('❌ Error exporting entities. See log messages for details. \n');
		this.logger.error('Error details:');
		this.logger.error('\n====================================\n');
		this.logger.error(`${error.message} \n`);
	}
}
