import { Column, Entity, Index, JoinColumn, ManyToOne } from '@n8n/typeorm';

import { WithStringId } from './abstract-entity';
import type { CustomFieldDefinition } from './custom-field-definition';

@Entity({ name: 'custom_field_option' })
@Index('IDX_custom_field_option_definitionId_labelKey', ['definitionId', 'labelKey'], {
	unique: true,
})
export class CustomFieldOption extends WithStringId {
	@Column({ type: 'varchar', length: 36 })
	definitionId: string;

	@ManyToOne('CustomFieldDefinition', 'options', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'definitionId' })
	definition: CustomFieldDefinition;

	@Column({ type: 'varchar', length: 128 })
	label: string;

	/** Lowercase `label`, for a case-insensitive unique label in each definition. */
	@Column({ type: 'varchar', length: 128 })
	labelKey: string;

	@Column({ type: 'int' })
	position: number;
}
