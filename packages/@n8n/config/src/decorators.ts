import 'reflect-metadata';
import { Container, Service } from '@n8n/di';
import { readFileSync } from 'fs';
import { z } from 'zod';

// eslint-disable-next-line @typescript-eslint/no-restricted-types
type Class = Function;
type Constructable<T = unknown> = new (rawValue: string) => T;
type PropertyKey = string | symbol;
type PropertyType = number | boolean | string | Class;
interface PropertyMetadata {
	type: PropertyType;
	envName?: string;
	schema?: z.ZodType<unknown>;
}

const globalMetadata = new Map<Class, Map<PropertyKey, PropertyMetadata>>();

const readEnv = (envName: string) => {
	if (envName in process.env) return process.env[envName];

	// Read the value from a file, if "_FILE" environment variable is defined
	const filePath = process.env[`${envName}_FILE`];
	if (filePath) {
		const value = readFileSync(filePath, 'utf8');
		// File contents commonly carry a trailing newline (e.g. `echo value > file`)
		const trimmed = value.trim();
		if (value !== trimmed) {
			console.warn(
				`[n8n] Warning: The file specified by ${envName}_FILE contained leading or trailing whitespace; the value was trimmed.`,
			);
		}
		return trimmed;
	}

	return undefined;
};

// Env values commonly carry stray whitespace or surrounding quotes (e.g. compose env_file,
// `echo value > file`); strip both so parsing doesn't silently fall back to the default value.
const normalizeEnvValue = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2');

/**
 * Reads an env value the way `@Env` does — including the `_FILE` variant and
 * whitespace/quote normalization — for code that must inspect raw values the
 * config schema rejects (e.g. detecting removed modes).
 */
export const readEnvValue = (envName: string): string | undefined => {
	const value = readEnv(envName);
	return value === undefined ? undefined : normalizeEnvValue(value);
};

const parseBooleanEnv = (value: string): boolean | undefined => {
	if (['true', '1'].includes(value.toLowerCase())) return true;
	if (['false', '0'].includes(value.toLowerCase())) return false;
	return undefined;
};

/**
 * Reads a boolean env value exactly as `@Env` parses it. Returns `undefined` when the
 * variable is unset or `@Env` would ignore its value and keep the default.
 */
export const readBooleanEnvValue = (envName: string): boolean | undefined => {
	const value = readEnv(envName);
	return value === undefined ? undefined : parseBooleanEnv(value);
};

export const Config: ClassDecorator = (ConfigClass: Class) => {
	const factory = function (...args: unknown[]) {
		const config = new (ConfigClass as new (...a: unknown[]) => Record<PropertyKey, unknown>)(
			...args,
		);
		const classMetadata = globalMetadata.get(ConfigClass);
		if (!classMetadata) {
			throw new Error('Invalid config class: ' + ConfigClass.name);
		}

		for (const [key, { type, envName, schema }] of classMetadata) {
			if (typeof type === 'function' && globalMetadata.has(type)) {
				config[key] = Container.get(type as Constructable);
			} else if (envName) {
				const value = readEnv(envName);
				if (value === undefined) continue;

				// A set-but-blank var (common in .env templates) must mean "unset" for
				// a numeric field: both `Number('')` and `z.coerce.number()` turn it
				// into 0, and 0 is a meaningful value for many of them (e.g. "disable"
				// or "wait indefinitely"). Normalized first, so a quoted blank (`""`
				// from a compose env_file) counts too, and checked before the schema
				// branch, which would otherwise coerce it.
				if (type === Number && normalizeEnvValue(value).trim() === '') continue;

				if (schema) {
					const result = schema.safeParse(normalizeEnvValue(value));
					if (result.error) {
						console.warn(
							`Invalid value for ${envName} - ${result.error.issues[0].message}. Falling back to default value.`,
						);
						continue;
					}
					config[key] = result.data;
				} else if (type === Number) {
					const parsed = Number(value);
					if (isNaN(parsed)) {
						console.warn(`Invalid number value for ${envName}: ${value}`);
					} else {
						config[key] = parsed;
					}
				} else if (type === Boolean) {
					const parsed = parseBooleanEnv(value);
					if (parsed === undefined) {
						console.warn(`Invalid boolean value for ${envName}: ${value}`);
					} else {
						config[key] = parsed;
					}
				} else if (type === Date) {
					const timestamp = Date.parse(value);
					if (isNaN(timestamp)) {
						console.warn(`Invalid timestamp value for ${envName}: ${value}`);
					} else {
						config[key] = new Date(timestamp);
					}
				} else if (type === String) {
					config[key] = normalizeEnvValue(value);
				} else {
					config[key] = new (type as Constructable)(value);
				}
			}
		}

		if (typeof config.sanitize === 'function') config.sanitize();

		return config;
	};
	// eslint-disable-next-line @typescript-eslint/no-unsafe-return
	return Service({ factory })(ConfigClass);
};

export const Nested: PropertyDecorator = (target: object, key: PropertyKey) => {
	const ConfigClass = target.constructor;
	const classMetadata = globalMetadata.get(ConfigClass) ?? new Map<PropertyKey, PropertyMetadata>();
	const type = Reflect.getMetadata('design:type', target, key) as PropertyType;
	classMetadata.set(key, { type });
	globalMetadata.set(ConfigClass, classMetadata);
};

export const Env =
	(envName: string, schema?: PropertyMetadata['schema']): PropertyDecorator =>
	(target: object, key: PropertyKey) => {
		const ConfigClass = target.constructor;
		const classMetadata =
			globalMetadata.get(ConfigClass) ?? new Map<PropertyKey, PropertyMetadata>();

		const type = Reflect.getMetadata('design:type', target, key) as PropertyType;
		const isZodSchema = schema instanceof z.ZodType;
		if (type === Object && !isZodSchema) {
			throw new Error(
				`Invalid decorator metadata on key "${key as string}" on ${ConfigClass.name}\n Please use explicit typing on all config fields`,
			);
		}

		classMetadata.set(key, { type, envName, schema });
		globalMetadata.set(ConfigClass, classMetadata);
	};
