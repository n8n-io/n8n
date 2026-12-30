import type { InstanceType } from '@n8n/constants';
import { ModuleMetadata, SystemTaskMetadata } from '@n8n/decorators';
import type {
	EntityClass,
	ModuleContext,
	ModuleSettings,
	PrometheusMetricsCollectorClass,
} from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { existsSync } from 'fs';
import type { NodeLoader } from 'n8n-workflow';
import path from 'path';
import { pathToFileURL } from 'url';

import { LicenseState } from '../license-state';
import { Logger } from '../logging/logger';
import { MissingModuleError } from './errors/missing-module.error';
import { ModuleConfusionError } from './errors/module-confusion.error';
import { ModuleLoadError } from './errors/module-load.error';
import { ModuleRequirementError } from './errors/module-requirement.error';
import { MODULE_MANIFEST, type ModuleName, type ModuleSpec } from './module-manifest';
import { ModulesConfig } from './modules.config';
import { requirementsOf, resolveModules } from './resolve-modules';

/** Modules that load from workspace packages instead of the n8n modules directory. */
export type PackagedModules = Partial<Record<ModuleName, () => Promise<unknown>>>;

const getModuleEntryPath = (modulesDir: string, moduleName: string, isEnterprise = false) =>
	path.join(modulesDir, isEnterprise ? `${moduleName}.ee` : moduleName, `${moduleName}.module.js`);

export const getModuleEntryUrl = (modulesDir: string, moduleName: string, isEnterprise = false) =>
	pathToFileURL(getModuleEntryPath(modulesDir, moduleName, isEnterprise)).href;

@Service()
export class ModuleRegistry {
	readonly entities: EntityClass[] = [];

	readonly nodeLoaders: NodeLoader[] = [];

	readonly settings: Map<string, ModuleSettings> = new Map();

	readonly context: Map<string, ModuleContext> = new Map();

	constructor(
		private readonly moduleMetadata: ModuleMetadata,
		private readonly licenseState: LicenseState,
		private readonly logger: Logger,
		private readonly modulesConfig: ModulesConfig,
		private readonly systemTaskMetadata: SystemTaskMetadata,
	) {}

	private readonly activeModules: string[] = [];

	private readonly loggedWarnings = new Set<string>();

	private readonly packagedModules: PackagedModules = {};

	registerPackagedModules(packagedModules: PackagedModules) {
		Object.assign(this.packagedModules, packagedModules);
	}

	get eligibleModules(): ModuleName[] {
		const { enabledModules, disabledModules } = this.modulesConfig;

		const doubleListed = enabledModules.filter((m) => disabledModules.includes(m));

		if (doubleListed.length > 0) throw new ModuleConfusionError(doubleListed);

		const { modules, missing, kept, ignored } = resolveModules(MODULE_MANIFEST, {
			enabled: enabledModules,
			disabled: disabledModules,
		});

		if (missing.length > 0) throw new ModuleRequirementError(missing);

		for (const { module, requiredBy } of kept) {
			this.warnOnce(
				`The "${module}" module cannot be disabled while the "${requiredBy}" module is enabled, because "${requiredBy}" requires it. n8n keeps the "${module}" module enabled. To disable it, also disable the "${requiredBy}" module.`,
			);
		}

		for (const { module, requiredBy } of ignored) {
			this.warnOnce(
				`The "${requiredBy}" module requires the "${module}" module, which is disabled. The features of "${requiredBy}" that use "${module}" do not work. Enable the "${module}" module, or also disable the "${requiredBy}" module.`,
			);
		}

		return modules;
	}

	/** The eligible modules are read many times, but the operator needs each warning once. */
	private warnOnce(message: string) {
		if (this.loggedWarnings.has(message)) return;
		this.loggedWarnings.add(message);
		this.logger.warn(message);
	}

	/**
	 * Loads [module name].module.ts for each eligible module.
	 * This only registers the database entities for module and should be done
	 * before instantiating the datasource.
	 *
	 * This will not register routes or do any other kind of module related
	 * setup.
	 */
	async loadModules(modules?: ModuleName[]) {
		let modulesDir: string;

		try {
			// docker + tests
			const n8nPackagePath = require.resolve('n8n/package.json');
			const n8nRoot = path.dirname(n8nPackagePath);
			const srcDirExists = existsSync(path.join(n8nRoot, 'src'));
			const dir = process.env.NODE_ENV === 'test' && srcDirExists ? 'src' : 'dist';
			modulesDir = path.join(n8nRoot, dir, 'modules');
		} catch {
			// local dev
			// n8n binary is inside the bin folder, so we need to go up two levels
			modulesDir = path.resolve(process.argv[1], '../../dist/modules');
		}

		for (const moduleName of modules ?? this.eligibleModules) {
			const importPackagedModule = this.packagedModules[moduleName];

			if (importPackagedModule) {
				try {
					await importPackagedModule();
				} catch (error) {
					throw new ModuleLoadError(moduleName, error);
				}

				continue;
			}

			const entryPath = getModuleEntryPath(modulesDir, moduleName);

			try {
				await import(pathToFileURL(entryPath).href);
			} catch (primaryError) {
				// Only an absent entrypoint means the module may live in the enterprise
				// directory instead. If the entrypoint is on disk, the failure comes from
				// its own code - e.g. a dependency it cannot resolve - so surface it.
				// Retrying with the enterprise path would replace it with a "cannot find
				// module" error for a directory that never existed, and send the reader
				// looking for a naming mistake. The filesystem is the reliable test here:
				// a missing dependency and a missing entrypoint can both surface as
				// `ERR_MODULE_NOT_FOUND`.
				if (existsSync(entryPath)) throw new ModuleLoadError(moduleName, primaryError);

				const enterpriseEntryPath = getModuleEntryPath(modulesDir, moduleName, true);

				try {
					await import(pathToFileURL(enterpriseEntryPath).href);
				} catch (enterpriseError) {
					if (existsSync(enterpriseEntryPath)) {
						throw new ModuleLoadError(moduleName, enterpriseError);
					}

					// Neither entrypoint is on disk.
					throw new MissingModuleError(
						moduleName,
						primaryError instanceof Error ? primaryError.message : '',
					);
				}
			}
		}

		for (const ModuleClass of this.moduleMetadata.getClasses()) {
			const entities = await Container.get(ModuleClass).entities?.();

			if (entities?.length) this.entities.push(...entities);

			const loaders = await Container.get(ModuleClass).nodeLoaders?.();

			if (loaders?.length) this.nodeLoaders.push(...loaders);

			await Container.get(ModuleClass).commands?.();
		}
	}

	/**
	 * Calls `init` on each eligible module.
	 *
	 * This will do things like registering routes, setup timers or other module
	 * specific setup.
	 *
	 * `ModuleRegistry.loadModules` must have been called before.
	 *
	 * @param only Init only these modules, for a one-off command that needs a few of them.
	 */
	async initModules(instanceType: InstanceType, only?: ModuleName[]) {
		const selected = only ? new Set<string>(only) : undefined;
		const specs: Readonly<Record<string, ModuleSpec | undefined>> = MODULE_MANIFEST;
		const skipped = new Set<string>();

		for (const [moduleName, moduleEntry] of this.moduleMetadata.getEntries()) {
			if (selected && !selected.has(moduleName)) continue;

			const { licenseFlag, instanceTypes, class: ModuleClass } = moduleEntry;

			if (licenseFlag !== undefined && !this.licenseState.isLicensed(licenseFlag)) {
				skipped.add(moduleName);
				this.logger.debug(`Skipped init for unlicensed module "${moduleName}"`);
				continue;
			}

			if (instanceTypes !== undefined && !instanceTypes.includes(instanceType)) {
				skipped.add(moduleName);
				this.logger.debug(
					`Skipped init for module "${moduleName}" (instance type "${instanceType}" not in: ${instanceTypes.join(', ')})`,
				);
				continue;
			}

			const missing = requirementsOf(specs[moduleName] ?? {}).find(
				({ module, legacy }) => !legacy && skipped.has(module),
			)?.module;
			if (missing) {
				skipped.add(moduleName);
				this.logger.warn(
					`Skipped init for module "${moduleName}", because the module "${missing}" that it requires did not start`,
				);
				continue;
			}

			await Container.get(ModuleClass).init?.();

			const systemTasks = await Container.get(ModuleClass).systemTasks?.();

			for (const taskClass of systemTasks ?? []) {
				this.systemTaskMetadata.register(taskClass);
			}

			const moduleSettings = await Container.get(ModuleClass).settings?.();

			if (moduleSettings) this.settings.set(moduleName, moduleSettings);

			const moduleContext = await Container.get(ModuleClass).context?.();

			if (moduleContext) this.context.set(moduleName, moduleContext);

			this.logger.debug(`Initialized module "${moduleName}"`);

			this.activeModules.push(moduleName);
		}
	}

	async getPrometheusMetricsCollectors(builtIns: readonly PrometheusMetricsCollectorClass[] = []) {
		const collectors = new Set(builtIns);
		for (const name of this.activeModules) {
			const entry = this.moduleMetadata.get(name);
			if (!entry) continue;

			const classes = await Container.get(entry.class).prometheusMetrics?.();
			for (const collector of classes ?? []) collectors.add(collector);
		}
		return [...collectors].map((Collector) => Container.get(Collector));
	}

	/** Registers fold steps contributed by every loaded module. Call after DB init. */
	async registerFoldSteps() {
		for (const ModuleClass of this.moduleMetadata.getClasses()) {
			await Container.get(ModuleClass).registerFoldSteps?.();
		}
	}

	/** Calls `ready` on each active module. Call it once the process can take work. */
	async readyModules() {
		for (const [moduleName, moduleEntry] of this.moduleMetadata.getEntries()) {
			if (!this.activeModules.includes(moduleName)) continue;
			await Container.get(moduleEntry.class).ready?.();
		}
	}

	/**
	 * Refreshes the settings for a specific module by calling its `settings` method.
	 * This will make sure that any changes to the module's settings are reflected in the registry
	 * and in turn available to other parts of the application (like front-end settings service).
	 * If the module does not provide settings, it removes any existing settings for that module.
	 */
	async refreshModuleSettings(moduleName: ModuleName) {
		const moduleEntry = this.moduleMetadata.get(moduleName);

		if (!moduleEntry) {
			this.logger.debug('Skipping settings refresh for unregistered module', { moduleName });
			return null;
		}

		const moduleSettings = await Container.get(moduleEntry.class).settings?.();

		if (moduleSettings) {
			this.settings.set(moduleName, moduleSettings);
		} else {
			this.settings.delete(moduleName);
		}

		return moduleSettings ?? null;
	}

	async shutdownModule(moduleName: ModuleName) {
		const moduleEntry = this.moduleMetadata.get(moduleName);

		if (!moduleEntry) {
			this.logger.debug('Skipping shutdown for unregistered module', { moduleName });
			return;
		}

		await Container.get(moduleEntry.class).shutdown?.();

		const index = this.activeModules.indexOf(moduleName);
		if (index > -1) this.activeModules.splice(index, 1);

		this.logger.debug(`Shut down module "${moduleName}"`);
	}

	isActive(moduleName: ModuleName) {
		return this.activeModules.includes(moduleName);
	}

	getActiveModules() {
		return this.activeModules;
	}
}
