/**
 * Convert bytes to megabytes (rounded to nearest integer)
 */
export function toMb(sizeInBytes: number): number {
	return Math.round(sizeInBytes / (1024 * 1024));
}

/**
 * Convert bytes to gigabytes (rounded to at most two decimals, so 1.5 GB stays 1.5)
 */
export function toGb(sizeInBytes: number): number {
	return Math.round((sizeInBytes / (1024 * 1024 * 1024)) * 100) / 100;
}

/**
 * Format a size for a user-facing limit: whole megabytes below one gigabyte
 * ("500 MB"), gigabytes with at most two decimals from there on ("1.5 GB")
 */
export function formatMbOrGb(sizeInBytes: number): string {
	if (sizeInBytes < 1024 * 1024 * 1024) {
		return `${toMb(sizeInBytes)} MB`;
	}

	return `${toGb(sizeInBytes)} GB`;
}

/**
 * Format a stored size for a user: whole kilobytes below 1 MB (at least 1 KB), megabytes with
 * one decimal below 1 GB, gigabytes with two decimals from there on. Rounds down, so a size
 * below a limit never reads as the limit. `roundUp` is for a size that must not read smaller,
 * such as what an upload needs
 */
export function formatStorageSize(
	sizeInBytes: number,
	{ roundUp = false }: { roundUp?: boolean } = {},
): string {
	const round = roundUp ? Math.ceil : Math.floor;
	if (sizeInBytes > 0 && sizeInBytes < 1024 * 1024) {
		return `${Math.max(1, round(sizeInBytes / 1024))} KB`;
	}
	if (sizeInBytes < 1024 * 1024 * 1024) {
		return `${round((sizeInBytes / (1024 * 1024)) * 10) / 10} MB`;
	}

	return `${round((sizeInBytes / (1024 * 1024 * 1024)) * 100) / 100} GB`;
}

/**
 * Format bytes to human-readable size with appropriate unit (B, KB, or MB)
 */
export function formatBytes(sizeInBytes: number): string {
	if (sizeInBytes < 1024) {
		return `${sizeInBytes}B`;
	} else if (sizeInBytes < 1024 * 1024) {
		return `${Math.round(sizeInBytes / 1024)}KB`;
	} else {
		return `${Math.round(sizeInBytes / (1024 * 1024))}MB`;
	}
}
