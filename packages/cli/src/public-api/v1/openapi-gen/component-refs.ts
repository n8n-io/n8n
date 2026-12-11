import { isRecord } from '@n8n/utils/is-record';

const COMPONENT_SCHEMA_REF = /^#\/components\/schemas\/(.+)$/;

/** Returns `Tag` for `'#/components/schemas/Tag'`, and `undefined` for any other value. */
export function componentNameOf(ref: unknown): string | undefined {
	return typeof ref === 'string' ? COMPONENT_SCHEMA_REF.exec(ref)?.[1] : undefined;
}

export function isDiscriminator(
	value: unknown,
): value is Record<string, unknown> & { propertyName: string } {
	return isRecord(value) && typeof value.propertyName === 'string';
}
