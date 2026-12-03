import { Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from '@n8n/typeorm';

import type { AnnotationTagEntity } from './annotation-tag-entity.ee';
import type { ExecutionAnnotationV2 } from './execution-annotation-v2.ee';

/**
 * Junction table between engine v2 execution annotations and annotation tags.
 */
@Entity({ name: 'execution_annotation_tags_v2' })
@Index('IDX_execution_annotation_tags_v2_tagId_executionId', ['tagId', 'executionId'])
export class AnnotationTagMappingV2 {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	executionId: string;

	@ManyToOne('ExecutionAnnotationV2', 'tagMappings', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'executionId', referencedColumnName: 'executionId' })
	annotation: ExecutionAnnotationV2;

	@PrimaryColumn({ type: 'varchar', length: 24 })
	tagId: string;

	@ManyToOne('AnnotationTagEntity', 'annotationMappingsV2', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'tagId' })
	tag: AnnotationTagEntity;
}
