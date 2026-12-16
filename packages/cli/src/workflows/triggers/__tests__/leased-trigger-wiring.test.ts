import type { Logger } from '@n8n/backend-common';
import type { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { mock } from 'vitest-mock-extended';

import type { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import { LeasedTriggerWiring } from '@/workflows/triggers/leased-trigger-wiring';
import type { WorkflowTriggerActivator } from '@/workflows/triggers/workflow-trigger-activator';
import type { WorkflowTriggerLeaseHolder } from '@/workflows/triggers/workflow-trigger-lease-holder';
import type { WorkflowTriggerLeaseSource } from '@/workflows/triggers/workflow-trigger-lease-source';

describe('LeasedTriggerWiring', () => {
	const logger = mock<Logger>();
	const activator = mock<WorkflowTriggerActivator>();
	const leaseService = mock<DurableLeaseService>();
	const holder = mock<WorkflowTriggerLeaseHolder>();
	const source = mock<WorkflowTriggerLeaseSource>();
	const registrar = mock<LeaseTriggerRegistrar>();
	let wiring: LeasedTriggerWiring;

	beforeEach(() => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		leaseService.registerKind.mockResolvedValue(undefined);
		wiring = new LeasedTriggerWiring(logger, activator, leaseService, holder, source, registrar);
	});

	it('registers the workflow-trigger kind with its holder and source, then sets the registrar', () => {
		wiring.init();

		expect(leaseService.registerKind).toHaveBeenCalledExactlyOnceWith({
			name: 'workflow-trigger',
			options: { maxFailedStarts: null },
			handler: holder,
			source,
		});
		expect(activator.setAsyncTriggerRegistrar).toHaveBeenCalledExactlyOnceWith(registrar);
		expect(leaseService.registerKind.mock.invocationCallOrder[0]).toBeLessThan(
			activator.setAsyncTriggerRegistrar.mock.invocationCallOrder[0],
		);
	});

	it('does not set a lease duration on the kind', () => {
		wiring.init();

		const [kind] = leaseService.registerKind.mock.calls[0];
		expect(kind.options).not.toHaveProperty('leaseSeconds');
	});

	it('returns and sets the registrar while the kind registration is still pending', () => {
		leaseService.registerKind.mockReturnValue(new Promise(() => {}));

		wiring.init();

		expect(activator.setAsyncTriggerRegistrar).toHaveBeenCalledExactlyOnceWith(registrar);
	});

	it('logs a warning and does not throw when the kind registration rejects', async () => {
		const error = new Error('registration failed');
		leaseService.registerKind.mockRejectedValue(error);

		expect(() => wiring.init()).not.toThrow();
		await vi.waitFor(() => {
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to register the workflow trigger lease kind',
				{ error },
			);
		});
		expect(activator.setAsyncTriggerRegistrar).toHaveBeenCalledExactlyOnceWith(registrar);
	});
});
