import { NODE_ID_MAX_LENGTH } from '@n8n/constants';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

import { WithTimestamps } from './abstract-entity';

@Index('IDX_wf_trigger_reg_registrationId', ['registrationId'], { unique: true })
@Entity({ name: 'workflow_trigger_registration' })
export class WorkflowTriggerRegistration extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	workflowId: string;

	@PrimaryColumn({ type: 'varchar', length: NODE_ID_MAX_LENGTH })
	nodeId: string;

	@Column({ type: 'uuid' })
	registrationId: string;

	@Column({ type: 'varchar', length: 36 })
	versionId: string;

	@Column({ type: 'int', default: 1 })
	replicaCount: number;
}
