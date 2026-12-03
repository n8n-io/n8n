/** Narrows the value that a select emits to a string. */
export function asString(value: unknown): string | undefined {
	return typeof value === 'string' && value !== '' ? value : undefined;
}
