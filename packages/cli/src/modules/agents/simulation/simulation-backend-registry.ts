import { Service } from '@n8n/di';

import type { SimulationBackend } from './tool-simulation.contracts';

/** Backend for test runs, registered by another module. Without one, simulated calls are blocked. */
@Service()
export class SimulationBackendRegistry {
	private backend: SimulationBackend | undefined;

	private fallback: SimulationBackend | undefined;

	/** Called once at module init, before any request, so the backend does not change at runtime. */
	register(backend: SimulationBackend): void {
		this.backend = backend;
	}

	get(): SimulationBackend | undefined {
		return this.backend;
	}

	/**
	 * The backend that answers a call the registered backend cannot serve, for example the LLM
	 * mock behind the AI Gym. Only a backend that asks for it uses it. Called once at module init.
	 */
	registerFallback(backend: SimulationBackend): void {
		this.fallback = backend;
	}

	getFallback(): SimulationBackend | undefined {
		return this.fallback;
	}
}
