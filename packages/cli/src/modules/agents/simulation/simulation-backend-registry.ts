import { Service } from '@n8n/di';

import type { SimulationBackend, SimulationBackendId } from './tool-simulation.contracts';

/**
 * Backends for test runs, registered by other modules. Each test chat uses the backend of its
 * simulator. Without that backend, its simulated calls are blocked.
 */
@Service()
export class SimulationBackendRegistry {
	private readonly backends = new Map<SimulationBackendId, SimulationBackend>();

	/** Called at module init, before any request, so the backends do not change at runtime. */
	register(backend: SimulationBackend): void {
		this.backends.set(backend.id, backend);
	}

	get(id: SimulationBackendId): SimulationBackend | undefined {
		return this.backends.get(id);
	}
}
