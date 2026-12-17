import { Logger } from '@n8n/backend-common';
import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { LeaseTriggerRegistrar } from './lease-trigger-registrar';
import { WorkflowTriggerActivator } from './workflow-trigger-activator';
import { WorkflowTriggerLeaseHolder } from './workflow-trigger-lease-holder';
import { workflowTriggerLeaseKindDefinition } from './workflow-trigger-lease-kind';
import { WorkflowTriggerLeaseSource } from './workflow-trigger-lease-source';

/** Registers the workflow-trigger lease kind and makes the lease registrar handle leased triggers. */
@Service()
export class LeasedTriggerWiring {
	constructor(
		private readonly logger: Logger,
		private readonly activator: WorkflowTriggerActivator,
		private readonly leaseService: DurableLeaseService,
		private readonly holder: WorkflowTriggerLeaseHolder,
		private readonly source: WorkflowTriggerLeaseSource,
		private readonly registrar: LeaseTriggerRegistrar,
	) {
		this.logger = this.logger.scoped('workflow-activation');
	}

	/** Sends the leased trigger nodes to the lease registrar on every later activation and deactivation. */
	useLeaseRegistrar(): void {
		this.activator.setAsyncTriggerRegistrar(this.registrar);
	}

	/** Registers the workflow-trigger lease kind, so that this main can claim and hold leased triggers. */
	registerLeaseKind(): void {
		// Not awaited: a slow or failed kind registration must not block or fail startup.
		this.leaseService
			.registerKind({
				...workflowTriggerLeaseKindDefinition,
				handler: this.holder,
				source: this.source,
			})
			.catch((error) => {
				this.logger.warn('Failed to register the workflow trigger lease kind', {
					error: ensureError(error),
				});
			});
	}
}
