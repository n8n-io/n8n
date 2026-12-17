import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

/** Observe the network during startup. Keep watching until the last readiness check passes. */
export function observeNetwork() {
	if (!process.env.CI || process.platform !== 'linux') return;

	const monitor = spawn('ip', ['monitor', 'link', 'address', 'route'], {
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let lastEvent = performance.now();
	let closed = false;
	monitor.on('error', (error) => {
		console.warn(`[network-stabilization] ip monitor not available: ${error.message}`);
		closed = true;
	});
	monitor.on('close', () => {
		closed = true;
	});
	monitor.stdout.on('data', () => {
		lastEvent = performance.now();
	});
	monitor.stderr.on('data', (data) => {
		console.warn(`[network-stabilization] ip monitor stderr: ${data}`);
	});

	return {
		async waitForQuiet(quietDurationMs: number, signal: AbortSignal) {
			while (!closed) {
				const remaining = lastEvent + quietDurationMs - performance.now();
				if (remaining <= 0) return;
				await wait(Math.ceil(remaining), undefined, { signal });
			}
		},
		[Symbol.dispose]() {
			if (!closed) monitor.kill();
		},
	};
}
