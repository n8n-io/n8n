/**
 * The simulator that answers app calls in a safe test chat. `gym` serves a test
 * copy of the apps. `llm-mock` makes up the replies. `none` means that no
 * simulator runs, so each simulated call is blocked.
 *
 * Matches `AgentTestRunBackend`, which the test-run tools response adds in
 * n8n#46756. Remove this type when `@n8n/api-types` exports it.
 */
export type AgentTestSimulationBackend = 'gym' | 'llm-mock' | 'none';

function isAgentTestSimulationBackend(value: unknown): value is AgentTestSimulationBackend {
	return value === 'gym' || value === 'llm-mock' || value === 'none';
}

/**
 * Reads the active simulator from a test-run tools response. A server without
 * the `backend` field, or with an unknown value, gives `undefined`.
 */
export function readAgentTestSimulationBackend(
	response: object,
): AgentTestSimulationBackend | undefined {
	if (!('backend' in response)) return undefined;
	return isAgentTestSimulationBackend(response.backend) ? response.backend : undefined;
}
