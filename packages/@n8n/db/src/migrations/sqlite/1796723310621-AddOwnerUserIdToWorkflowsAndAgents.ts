import { AddOwnerUserIdToWorkflowsAndAgents1796723310621 as BaseMigration } from '../common/1796723310621-AddOwnerUserIdToWorkflowsAndAgents';

/** `down()` recreates `workflow_entity` and `agents` on SQLite. Both have incoming cascading foreign keys, so keep their dependents. */
export class AddOwnerUserIdToWorkflowsAndAgents1796723310621 extends BaseMigration {
	withFKsDisabled = true as const;
}
