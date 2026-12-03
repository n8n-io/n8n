import {
	Column,
	Entity,
	Index,
	JoinTable,
	ManyToMany,
	OneToMany,
	PrimaryColumn,
} from '@n8n/typeorm';
import type { AnnotationVote } from 'n8n-workflow';

import { WithTimestamps } from './abstract-entity';
import type { AnnotationTagEntity } from './annotation-tag-entity.ee';
import type { AnnotationTagMappingV2 } from './annotation-tag-mapping-v2.ee';

@Entity({ name: 'execution_annotations_v2' })
@Index('IDX_execution_annotations_v2_workflowId_executionId', ['workflowId', 'executionId'])
export class ExecutionAnnotationV2 extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	executionId: string;

	@Column({ type: 'varchar', length: 36 })
	workflowId: string;

	/**
	 * This field stores the up- or down-vote of the execution by user.
	 */
	@Column({ type: 'varchar', length: 6, nullable: true })
	vote: AnnotationVote | null;

	/**
	 * Custom text note added to the execution by user.
	 */
	@Column({ type: 'text', nullable: true })
	note: string | null;

	@ManyToMany('AnnotationTagEntity', 'annotationsV2')
	@JoinTable({
		name: 'execution_annotation_tags_v2',
		joinColumn: {
			name: 'executionId',
			referencedColumnName: 'executionId',
		},
		inverseJoinColumn: {
			name: 'tagId',
			referencedColumnName: 'id',
		},
	})
	tags?: AnnotationTagEntity[];

	@OneToMany('AnnotationTagMappingV2', 'annotation')
	tagMappings: AnnotationTagMappingV2[];
}
