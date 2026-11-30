import { Service } from '@n8n/di';

import { ActiveWorkflowTriggers } from './active-workflow-triggers';

/** Holds the triggers armed under a lease, apart from the ones the leader arms. */
@Service()
export class LeasedTriggerRegistry extends ActiveWorkflowTriggers {}
