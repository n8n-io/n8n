import { WithTimestamps } from '@n8n/db';
import type { WorkflowEntity } from '@n8n/db';
import { Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, type Relation } from '@n8n/typeorm';

import type { SecurityRuleState } from './security-rule-state.entity';

/**
 * A workflow that uses the node of a rule, in its draft or its published version. A save
 * listener keeps the rows current. The row goes with its workflow and with its rule.
 */
@Entity({ name: 'security_rule_affected_workflow' })
@Index(['workflowId'])
export class SecurityRuleAffectedWorkflow extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 128 })
	ruleId: string;

	@ManyToOne('SecurityRuleState', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'ruleId' })
	rule: Relation<SecurityRuleState>;

	@PrimaryColumn({ type: 'varchar', length: 36 })
	workflowId: string;

	@ManyToOne('WorkflowEntity', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'workflowId' })
	workflow: Relation<WorkflowEntity>;
}
