/**
 * A fake of `navigator.locks` with exclusive locks only. A lock goes to the next request when the
 * callback of the holder settles, as in the browser.
 */
export function createFakeLocks() {
	const tails = new Map<string, Promise<void>>();

	return {
		async request(name: string, callback: () => unknown): Promise<unknown> {
			const previous = tails.get(name) ?? Promise.resolve();
			let release = () => {};
			tails.set(
				name,
				previous.then(
					async () =>
						await new Promise<void>((resolve) => {
							release = resolve;
						}),
				),
			);
			await previous;
			try {
				return await callback();
			} finally {
				release();
			}
		},
	};
}

/** Holds a lock until `release` is called, like a tab that lives until it dies. */
export async function holdLock(locks: ReturnType<typeof createFakeLocks>, name: string) {
	let release = () => {};
	await new Promise<void>((granted) => {
		void locks.request(name, async () => {
			granted();
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		});
	});
	return { release: () => release() };
}
