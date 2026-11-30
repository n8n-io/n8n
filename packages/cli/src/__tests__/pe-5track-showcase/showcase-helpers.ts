import { expect } from 'vitest';

/**
 * Dynamically loads a workspace or aliased module without failing Vitest's
 * static import graph when running against unmodified baseline `c2a0add9a`.
 */
export async function tryLoadModule<T = Record<string, unknown>>(
	specifier: string,
): Promise<T | null> {
	try {
		return (await import(/* @vite-ignore */ specifier)) as T;
	} catch {
		return null;
	}
}

/**
 * Fails with a clear architectural defect message when a required capability
 * or production seam is absent on baseline.
 */
export function requireCapability<T>(
	capability: T | null | undefined,
	defectMessage: string,
): NonNullable<T> {
	expect(capability, defectMessage).toBeDefined();
	expect(capability, defectMessage).not.toBeNull();
	return capability as NonNullable<T>;
}
