import { Service } from '@n8n/di';

import { ActiveWorkflowTriggers } from './active-workflow-triggers';

@Service()
export class LeasedTriggerRegistry extends ActiveWorkflowTriggers {}
