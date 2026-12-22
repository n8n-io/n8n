/** Bull and shutdown timeouts at n8n defaults, divided by `scale`. */
export function scaledTimeouts(scale: number): Record<string, string> {
	if (!(scale >= 1)) throw new Error(`scale must be 1 or more, got ${scale}`);
	const scaled = (value: number): string => String(Math.max(1, Math.round(value / scale)));
	return {
		QUEUE_WORKER_LOCK_DURATION: scaled(60_000),
		QUEUE_WORKER_LOCK_RENEW_TIME: scaled(10_000),
		QUEUE_WORKER_STALLED_INTERVAL: scaled(30_000),
		N8N_GRACEFUL_SHUTDOWN_TIMEOUT: scaled(30),
	};
}

const LICENCE_KEYS = ['N8N_LICENSE_ACTIVATION_KEY', 'N8N_LICENSE_CERT'] as const;

/** Blanks the licence that the containers package forwards from the shell, except for a multi-main stack, which must have one. */
export function licenceEnv(
	mains: number,
	shell: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	if (mains <= 1) return Object.fromEntries(LICENCE_KEYS.map((key) => [key, '']));
	if (!LICENCE_KEYS.some((key) => shell[key])) {
		throw new Error(`a multi-main stack needs ${LICENCE_KEYS.join(' or ')} in the environment`);
	}
	return {};
}
