export function track(set: Set<Promise<void>>, promise: Promise<void>): void {
	const tracked = promise.finally(() => set.delete(tracked));
	set.add(tracked);
}

export async function settled(promise: Promise<unknown>): Promise<void> {
	await promise.then(
		() => {},
		() => {},
	);
}

/** Resolves after `ms`, or at once when the signal aborts. */
export async function sleepUnlessAborted(
	ms: number,
	signal: AbortSignal | undefined,
): Promise<void> {
	if (signal?.aborted) return;
	await new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal?.addEventListener('abort', done, { once: true });
	});
}
