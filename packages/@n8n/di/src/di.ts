import 'reflect-metadata';

/**
 * Represents a class constructor type that can be instantiated with 'new'
 * @template T The type of instance the constructor creates
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Constructable<T = unknown> = new (...args: any[]) => T;

export type AbstractConstructable<T = unknown> = abstract new (...args: unknown[]) => T;

export type ServiceIdentifier<T = unknown> = Constructable<T> | AbstractConstructable<T>;

type Factory<T = unknown> = (...args: unknown[]) => T;

interface Options<T> {
	factory?: Factory<T>;
}

/** Weak keys, so that a class that nothing uses any more can be collected. */
const registrations = new WeakMap<ServiceIdentifier, Options<unknown>>();

const instances = new Map<ServiceIdentifier, unknown>();

/**
 * Decorator that marks a class as available for dependency injection.
 * @param options Configuration options for the injectable class
 * @param options.factory Optional factory function to create instances of this class
 * @returns A class decorator to be applied to the target class
 */
// eslint-disable-next-line @typescript-eslint/no-restricted-types
export function Service(): Function;
// eslint-disable-next-line @typescript-eslint/no-restricted-types
export function Service<T = unknown>(options: Options<T>): Function;
export function Service<T>({ factory }: Options<T> = {}) {
	return function (target: Constructable<T>) {
		registrations.set(target, { factory });
		instances.delete(target);
		return target;
	};
}

class DIError extends Error {
	constructor(message: string) {
		super(`[DI] ${message}`);
	}
}

class ContainerClass {
	/** Stack to track types being resolved to detect circular dependencies */
	private readonly resolutionStack: ServiceIdentifier[] = [];

	/**
	 * Checks if a type is registered in the container
	 * @template T The type to check for
	 * @param type The constructor of the type to check
	 * @returns True if the type is registered (has metadata), false otherwise
	 */
	has<T>(type: ServiceIdentifier<T>): boolean {
		return registrations.has(type) || instances.has(type);
	}

	/**
	 * Retrieves or creates an instance of the specified type from the container
	 * @template T The type of instance to retrieve
	 * @param type The constructor of the type to retrieve
	 * @returns An instance of the specified type with all dependencies injected
	 * @throws {DIError} If circular dependencies are detected or if the type is not injectable
	 */
	get<T>(type: ServiceIdentifier<T>): T {
		const { resolutionStack } = this;

		if (resolutionStack.includes(type)) {
			throw new DIError(
				`Circular dependency detected: ${[...resolutionStack, type].map((t) => t.name).join(' -> ')}`,
			);
		}

		const existing = instances.get(type) as T | undefined;
		if (existing) return existing;

		const registration = registrations.get(type) as Options<T> | undefined;
		if (!registration && !instances.has(type)) {
			// Special case: Allow undefined returns for non-decorated constructor params
			// when resolving a dependency chain (i.e., resolutionStack not empty)
			if (resolutionStack.length) return undefined as T;
			throw new DIError(`${type.name} is not decorated with ${Service.name}`);
		}

		// Add current type to resolution stack before resolving dependencies
		resolutionStack.push(type);

		try {
			let instance: T;

			const paramTypes = (Reflect.getMetadata('design:paramtypes', type) ?? []) as Constructable[];

			const dependencies = paramTypes.map(<P>(paramType: Constructable<P>) => {
				// `undefined` (tsc) or `Object` (SWC/OXC) means the compiler could not resolve
				// the paramtype to a concrete class — either a forward-referenced circular
				// import or a non-class type (object literal, union, generic, primitive).
				// Pass undefined; the constructor's default value (if any) will handle it.
				if (paramType === undefined || paramType === (Object as unknown as Constructable<P>)) {
					return undefined;
				}
				return this.get(paramType);
			});

			if (registration?.factory) {
				instance = registration.factory(...dependencies);
			} else {
				// Create new instance with resolved dependencies
				instance = new (type as Constructable)(...dependencies) as T;
			}

			instances.set(type, instance);
			return instance;
		} catch (error) {
			if (error instanceof TypeError && error.message.toLowerCase().includes('abstract')) {
				throw new DIError(`${type.name} is an abstract class, and cannot be instantiated`);
			}
			throw error;
		} finally {
			resolutionStack.pop();
		}
	}

	/**
	 * Manually sets an instance for a specific type in the container
	 * @template T The type of instance being set
	 * @param type The constructor of the type to set. This can also be an abstract class
	 * @param instance The instance to store in the container
	 */
	set<T>(type: ServiceIdentifier<T>, instance: T): void {
		instances.set(type, instance);
	}

	/** Clears all instantiated instances from the container while preserving type registrations */
	reset(): void {
		instances.clear();
	}
}

/**
 * Global dependency injection container instance
 * Used to retrieve and manage class instances and their dependencies
 */
export const Container = new ContainerClass();
