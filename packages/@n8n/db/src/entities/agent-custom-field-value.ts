import { Column, Entity, Index, JoinColumn, ManyToOne } from '@n8n/typeorm';

import { WithStringId } from './abstract-entity';
import type { CustomFieldDefinition } from './custom-field-definition';
import type { CustomFieldOption } from './custom-field-option';
import type { User } from './user';

/** Exactly one of `optionId` and `userId` is set. A check constraint enforces this. */
@Entity({ name: 'agent_custom_field_value' })
@Index('IDX_agent_field_value_def_option_resource', ['definitionId', 'optionId', 'agentId'], {
	unique: true,
})
@Index('IDX_agent_field_value_def_user_resource', ['definitionId', 'userId', 'agentId'], {
	unique: true,
})
@Index('IDX_agent_field_value_single_value_resource', ['singleValueKey', 'agentId'], {
	unique: true,
})
@Index('IDX_agent_field_value_optionId', ['optionId'])
@Index('IDX_agent_field_value_userId', ['userId'])
@Index('IDX_agent_field_value_agentId', ['agentId'])
export class AgentCustomFieldValue extends WithStringId {
	@Column({ type: 'varchar', length: 36 })
	definitionId: string;

	@ManyToOne('CustomFieldDefinition', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'definitionId' })
	definition: CustomFieldDefinition;

	/**
	 * Plain column, no relation to the `Agent` entity: `Agent` lives in
	 * `packages/cli`, and a cross-package relation target breaks `@n8n/db`-only
	 * test data sources. The migration adds the foreign key to `agents(id)`.
	 */
	@Column({ type: 'varchar', length: 36 })
	agentId: string;

	@Column({ type: 'varchar', length: 36, nullable: true })
	optionId: string | null;

	@ManyToOne('CustomFieldOption', { onDelete: 'CASCADE', nullable: true })
	@JoinColumn({ name: 'optionId' })
	option: CustomFieldOption | null;

	@Column({ type: 'uuid', nullable: true })
	userId: string | null;

	@ManyToOne('User', { onDelete: 'CASCADE', nullable: true })
	@JoinColumn({ name: 'userId' })
	user: User | null;

	/**
	 * The definition id for a `single-select` or `user` value, NULL for a `multi-select` value.
	 * The unique index on `(singleValueKey, agentId)` then permits only one value for each
	 * single-value custom field of an agent. NULLs do not collide. A check constraint makes sure
	 * that the key is NULL or the definition id, and that a `user` value has it.
	 */
	@Column({ type: 'varchar', length: 36, nullable: true })
	singleValueKey: string | null;
}
