import type { MigrationContext, ReversibleMigration } from '../migration-types';

const annotationsV2TableName = 'execution_annotations_v2';
const annotationTagMappingsV2TableName = 'execution_annotation_tags_v2';

export class CreateExecutionAnnotationV2Tables1796250000000 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(annotationsV2TableName)
			.withColumns(
				column('executionId').uuid.primary.notNull,
				column('workflowId').varchar(36).notNull,
				column('vote').varchar(6).withEnumCheck(['up', 'down']),
				column('note').text,
			)
			.withIndexOn(['workflowId', 'executionId'])
			.withForeignKey('workflowId', {
				tableName: 'workflow_entity',
				columnName: 'id',
				onDelete: 'CASCADE',
			}).withTimestamps;

		await createTable(annotationTagMappingsV2TableName)
			.withColumns(
				column('executionId').uuid.notNull.primary,
				column('tagId').varchar(24).notNull.primary,
			)
			.withForeignKey('executionId', {
				tableName: annotationsV2TableName,
				columnName: 'executionId',
				onDelete: 'CASCADE',
			})
			.withForeignKey('tagId', {
				tableName: 'annotation_tag_entity',
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withIndexOn(['tagId', 'executionId']);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable(annotationTagMappingsV2TableName);
		await dropTable(annotationsV2TableName);
	}
}
