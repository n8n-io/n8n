import type { z, ZodType } from 'zod/v4';

import { getEventValidationError } from './validate';

export type TelemetryEventInput = {
	readonly name: string;
	readonly description: string;
	readonly properties: ZodType;
	/**
	 * The event has no `user_id` on purpose: it describes an instance, or an action of a person
	 * who is not signed in. PostHog drops it and the warehouse keeps it. The backend does not warn
	 * about the missing `user_id` for such an event.
	 */
	readonly userIdOptional?: true;
};

export type TelemetryEventDef = TelemetryEventInput & {
	readonly getValidationError: (properties: unknown) => string | null;
};

export type InferTelemetryProps<T extends TelemetryEventInput> = z.infer<T['properties']>;

export type TelemetryEventRegistry = Record<string, Record<string, TelemetryEventDef>>;

export function defineTelemetryEvents<const T extends Record<string, TelemetryEventInput>>(
	events: T,
): { readonly [K in keyof T]: T[K] & TelemetryEventDef } {
	const result: Record<string, TelemetryEventDef> = {};
	for (const [key, event] of Object.entries(events)) {
		result[key] = {
			...event,
			getValidationError: (properties: unknown) => getEventValidationError(event, properties),
		};
	}
	return result as { readonly [K in keyof T]: T[K] & TelemetryEventDef };
}
