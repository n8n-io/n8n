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
import { ModulesConfig } from './modules.config';
import type { ModuleName } from './modules.config';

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

	private readonly defaultModules: ModuleName[] = [
		// policy-infrastructure leads: it registers the enforcement implementation
		// that every policy feature's checks are run by.
		'policy-infrastructure',
		// inbound-auth-core binds the inbound-auth contracts that later modules inject. Modules
		// initialize in this order, and an unbound abstract constructor parameter resolves to
		// `undefined` in the container, so it has to run before every consumer.
		'inbound-auth-core',
		'insights',
		'external-secrets',
		'community-packages',
		'data-table',
		// oauth-server precedes mcp and mcp-servers: mcp registers a protected
		// resource with the oauth-server module's registry on init, and the
		// custom MCP servers runtime will do the same.
		'oauth-server',
		'mcp',
		'mcp-servers',
		// service-accounts follows oauth-server: it registers the client of each account
		// at the OAuth server and checks that that module is active.
		'service-accounts',
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		'mcp-discovery',
		// EOF Experiment cleanup
		'provisioning',
		'breaking-changes',
		'source-control',
		'dynamic-credentials',
		// chat-hub is deprecated and off by default. Opt in with N8N_ENABLED_MODULES=chat-hub.
		'sso-oidc',
		'sso-saml',
		'log-streaming',
		'ldap',
		'quick-connect',
		'workflow-builder',
		'favorites',
		'redaction',
		'instance-registry',
		'otel',
		'token-exchange',
		'instance-version-history',
		'encryption-key-manager',
		'oauth-jwe',
		'n8n-packages',
		'runtime-credentials',
		'mcp-registry',
		'mcp-guard',
		'workflow-reviews',
		'inbox',
		'promotions',
		'model-catalog',
		// skills precedes instance-ai and agents: agents keeps its skills in the
		// skills module, so skills must start first. See `eligibleModules`.
		'skills',
		'instance-ai',
		// knowledge precedes agents: a module counts as active only after its own
		// init, and the agents module reads `isActive('knowledge')` in `settings()`.
		'knowledge',
		'agents',
		// hardening-rules follows agents: its startup scan reads agents when `isActive('agents')`,
		// and a module counts as active only after its own init.
		'hardening-rules',
		'agent-evals',
		'scim',
		'type-availability-policies',
		'execution-ledger',
		'execution-limits',
		'custom-fields',
	];

	private readonly activeModules: string[] = [];

	private warnedSkillsKept = false;

	private readonly packagedModules: PackagedModules = {};

	registerPackagedModules(packagedModules: PackagedModules) {
		Object.assign(this.packagedModules, packagedModules);
	}

	get eligibleModules(): ModuleName[] {
		const { enabledModules, disabledModules } = this.modulesConfig;

		const doubleListed = enabledModules.filter((m) => disabledModules.includes(m));

		if (doubleListed.length > 0) throw new ModuleConfusionError(doubleListed);

		const defaultPlusEnabled = [...new Set([...this.defaultModules, ...enabledModules])];

		// Agents keep their skills in the skills module, so the agents module needs the skills module.
		const agentsOn = defaultPlusEnabled.includes('agents') && !disabledModules.includes('agents');
		const keepSkills = agentsOn && disabledModules.includes('skills');
		if (keepSkills && !this.warnedSkillsKept) {
			this.warnedSkillsKept = true;
			this.logger.warn(
				'The "skills" module cannot be disabled while the "agents" module is enabled, because agents keep their skills in the skills module. n8n keeps the "skills" module enabled. To disable it, also disable the "agents" module.',
			);
		}

		return defaultPlusEnabled.filter(
			(m) => !disabledModules.includes(m) || (keepSkills && m === 'skills'),
		);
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

		for (const [moduleName, moduleEntry] of this.moduleMetadata.getEntries()) {
			if (selected && !selected.has(moduleName)) continue;

			const { licenseFlag, instanceTypes, class: ModuleClass } = moduleEntry;

			if (licenseFlag !== undefined && !this.licenseState.isLicensed(licenseFlag)) {
				this.logger.debug(`Skipped init for unlicensed module "${moduleName}"`);
				continue;
			}

			if (instanceTypes !== undefined && !instanceTypes.includes(instanceType)) {
				this.logger.debug(
					`Skipped init for module "${moduleName}" (instance type "${instanceType}" not in: ${instanceTypes.join(', ')})`,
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
