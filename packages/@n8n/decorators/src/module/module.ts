import type { LICENSE_FEATURES, InstanceType } from '@n8n/constants';
import { Container, Service, type Constructable } from '@n8n/di';
import type { NodeLoader } from 'n8n-workflow';

import { ModuleMetadata } from './module-metadata';
import type { PrometheusMetricsCollectorClass } from './prometheus-metrics';
import type { SystemTaskClass } from '../system-task/system-task';

/**
 * Structurally similar (not identical) interface to typeorm's `BaseEntity`
 * to prevent importing `@n8n/typeorm` into `@n8n/decorators`.
 */
export interface BaseEntity {
	hasId(): boolean;
	save(options?: unknown): Promise<this>;
	remove(options?: unknown): Promise<this>;
	softRemove(options?: unknown): Promise<this>;
	recover(options?: unknown): Promise<this>;
	reload(): Promise<void>;
}

export interface CreatedAtEntity {
	createdAt: Date;
}
export interface UpdatedAtEntity {
	updatedAt: Date;
}
export interface TimestampedEntity extends CreatedAtEntity, UpdatedAtEntity {}

export interface TimestampedIdEntity extends TimestampedEntity {
	id: string;
}

export type EntityClass = new () =>
	| BaseEntity
	| TimestampedIdEntity
	| TimestampedEntity
	| CreatedAtEntity
	| UpdatedAtEntity;

export type ModuleSettings = Record<string, unknown>;
export type ModuleContext = Record<string, unknown>;

export interface ModuleInterface {
	init?(): Promise<void>;
	shutdown?(): Promise<void>;

	/**
	 * Called once the process can take work: after every module ran `init()`
	 * and nodes finished loading. Only workers call it today. Start pulling
	 * jobs here, not in `init()`.
	 */
	ready?(): Promise<void>;

	commands?(): Promise<void>;

	/**
	 * Return a list of entities to register with the typeorm database connection.
	 *
	 * @example [ InsightsByPeriod, InsightsMetadata, InsightsRaw ]
	 */
	entities?(): Promise<EntityClass[]>;

	/**
	 * Return an object with settings to send to the client via `/module-settings`.
	 *
	 * @example { summary: true, dashboard: false }
	 */
	settings?(): Promise<ModuleSettings>;

	/**
	 * Return an object to merge into workflow context, a.k.a. `WorkflowExecuteAdditionalData`.
	 * This object will be namespaced under the module name set by `@BackendModule('name')`.
	 *
	 * @example
	 * ```ts
	 * // at Module.context()
	 * { proxy: Container.get(InsightsProxyService) }
	 *
	 * // at callsite
	 * additionalData.insights.proxy.method()
	 * ```
	 *
	 * For type safety, add the module context to `IWorkflowExecuteAdditionalData`.
	 *
	 * ```ts
	 * export interface IWorkflowExecuteAdditionalData {
	 *   insights?: {
	 *     proxy: { method: () => void };
	 *   };
	 * }
	 * ```
	 */
	context?(): Promise<ModuleContext>;

	/**
	 * Return the system task classes this module contributes. Each returned
	 * class is registered with the system task registry after the module's
	 * `init()`. Return an empty array when a config or environment gate keeps
	 * the module's tasks off.
	 *
	 * @example [ InsightsCompactionTask, InsightsPruningTask ]
	 */
	systemTasks?(): Promise<SystemTaskClass[]>;

	/** Use dynamic imports here so collectors load only when Prometheus starts. */
	prometheusMetrics?(): Promise<PrometheusMetricsCollectorClass[]>;

	/**
	 * Register the fold steps this module contributes to the execution ledger.
	 * Runs after the database connects, without initializing the full module.
	 */
	registerFoldSteps?(): Promise<void>;

	/**
	 * Return zero or more node loaders contributed by this module.
	 *
	 * A loader can wrap a directory of node packages (using`scanDirectoryForPackages`)
	 * or return nodes from any source (external APIs, static data...).
	 *
	 * Each loader's `packageName` must be unique across all loaders.
	 */
	nodeLoaders?(): Promise<NodeLoader[]>;
}

export type ModuleClass = Constructable<ModuleInterface>;

export type LicenseFlag = (typeof LICENSE_FEATURES)[keyof typeof LICENSE_FEATURES];

export type BackendModuleOptions = {
	/** Canonical name of the backend module. Use kebab-case.*/
	name: string;

	/**
	 * If present, initialize the module only if the instance has access to a licensed feature.
	 * Multiple license flags use `OR` logic, i.e. at least one must be licensed.
	 */
	licenseFlag?: LicenseFlag | LicenseFlag[];

	/** If present, initialize the module only if the instance type is one of the specified types. */
	instanceTypes?: InstanceType[];
};

export const BackendModule =
	(opts: BackendModuleOptions): ClassDecorator =>
	(target) => {
		Container.get(ModuleMetadata).register(opts.name, {
			class: target as unknown as ModuleClass,
			licenseFlag: opts?.licenseFlag,
			instanceTypes: opts?.instanceTypes,
		});

		// eslint-disable-next-line @typescript-eslint/no-unsafe-return
		return Service()(target);
	};
