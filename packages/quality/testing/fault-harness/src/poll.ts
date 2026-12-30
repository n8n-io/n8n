import { sleep } from '@n8n/utils/sleep';

/** Calls `read` until `isDone` accepts its result or the timeout passes, and returns the last result. */
export async function poll<T>(
	read: () => Promise<T>,
	isDone: (value: T) => boolean,
	timeoutMs: number,
	intervalMs = 250,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let value = await read();
	while (!isDone(value) && Date.now() <= deadline) {
		await sleep(intervalMs);
		value = await read();
	}
	return value;
}
