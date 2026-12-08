/**
 * The backend that answers app calls in a safe test chat. `gym` serves a
 * test copy of the apps. `llm-mock` makes up the replies.
 */
export type AgentTestSimulationBackend = 'gym' | 'llm-mock';

/** The Gym is the default for safe testing. The LLM mock is only a fallback. */
export const DEFAULT_AGENT_TEST_SIMULATION_BACKEND: AgentTestSimulationBackend = 'gym';
