/** Resolve to the rejection of a promise, typed as an error with the extra fields the node attaches */
export async function rejection(
	promise: Promise<unknown>,
): Promise<Error & Record<string, unknown>> {
	try {
		await promise;
	} catch (error) {
		return error as Error & Record<string, unknown>;
	}
	throw new Error('expected the promise to reject');
}
