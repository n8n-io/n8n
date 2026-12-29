import {
	inTest,
	isContainedWithin,
	isEnvFeatureEnabled,
	Logger,
	ModuleRegistry,
} from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Container, Service } from '@n8n/di';
import { isWindowsFilePath } from '@n8n/utils/files/is-windows-file-path';
import type ParcelWatcher from '@parcel/watcher';
import glob from 'fast-glob';
import fsPromises from 'fs/promises';
import type { Class, OutputSchemaLookup, Types } from 'n8n-core';
import {
	CUSTOM_EXTENSION_ENV,
	DirectoryLoader,
	ErrorReporter,
	InstanceSettings,
	CustomDirectoryLoader,
	PackageDirectoryLoader,
	LazyPackageDirectoryLoader,
	UnrecognizedCredentialTypeError,
	UnrecognizedNodeTypeError,
	ExecutionContextHookRegistry,
	CUSTOM_NODES_PACKAGE_NAME,
	resolveOutputSchemaPath,
	loadOutputSchema,
	OUTPUT_PARSER_SCHEMA_VARIANT,
} from 'n8n-core';
import type {
	KnownNodesAndCredentials,
	INodeTypeDescription,
	LoadedClass,
	ICredentialType,
	INodeType,
	IVersionedNodeType,
	INodeProperties,
	LoadedNodesAndCredentials,
	NodeLoader,
} from 'n8n-workflow';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { injectDomainRestrictionFields, NodeHelpers } from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import path from 'path';
import picocolors from 'picocolors';

import { CUSTOM_API_CALL_KEY, CUSTOM_API_CALL_NAME, CLI_DIR, inE2ETests } from '@/constants';
import {
	CredentialTypeConflictError,
	formatCredentialTypeConflicts,
} from '@/errors/response-errors/credential-type-conflict.error';
import { defaultDiscriminators, getParameterDefaults } from '@/output-schema-parameter-defaults';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import { createAiTools, createHitlTools } from '@/tool-generation';

/**
 * Credential type conflicts that do not block a package, keyed by credential type.
 * The package's definition replaces the definition of the built-in package.
 *
 * `braveSearchApi`: core added it for Instance AI after the verified Brave Search
 * package already used the name. Both definitions have the same `apiKey` field,
 * and Instance AI and Agents only read that field. This is a temporary fix: the
 * correct fix is to rename the core credential and migrate its saved credentials.
 * Remove this entry when that is done (RLY-690).
 */
const ALLOWED_CREDENTIAL_TYPE_OVERRIDES: Readonly<
	Record<string, { packageName: string; replaces: string }>
> = {
	braveSearchApi: {
		packageName: '@brave/n8n-nodes-brave-search',
		replaces: '@n8n/n8n-nodes-langchain',
	},
};

function isAllowedCredentialTypeOverride(
	credentialType: string,
	packageName: string,
	ownerPackageName: string,
) {
	const override = Object.hasOwn(ALLOWED_CREDENTIAL_TYPE_OVERRIDES, credentialType)
		? ALLOWED_CREDENTIAL_TYPE_OVERRIDES[credentialType]
		: undefined;
	return override?.packageName === packageName && override.replaces === ownerPackageName;
}

@Service()
export class LoadNodesAndCredentials {
	private known: KnownNodesAndCredentials = { nodes: {}, credentials: {} };

	// This contains the actually loaded objects, and their source paths
	loaded: LoadedNodesAndCredentials = { nodes: {}, credentials: {} };

	// For nodes, this only contains the descriptions, loaded from either the
	// actual file, or the lazy loaded json
	types: Types = { nodes: [], credentials: [] };

	loaders: Record<string, NodeLoader> = {};

	excludeNodes = this.globalConfig.nodes.exclude;

	includeNodes = this.globalConfig.nodes.include;

	private postProcessors: Array<() => Promise<void>> = [];

	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly instanceSettings: InstanceSettings,
		private readonly globalConfig: GlobalConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly executionContextHookRegistry: ExecutionContextHookRegistry,
		private readonly nodeSoftExclude: NodeSoftExcludeService,
	) {}

	async init() {
		if (inTest) throw new UnexpectedError('Not available in tests');

		// Make sure the imported modules can resolve dependencies fine.
		// Preserve any existing NODE_PATH (e.g. set by Docker ENV for global npm packages)
		// so that the task runner subprocess can also resolve externally installed modules.
		const delimiter = process.platform === 'win32' ? ';' : ':';
		process.env.NODE_PATH = [module.paths.join(delimiter), process.env.NODE_PATH]
			.filter(Boolean)
			.join(delimiter);

		// @ts-expect-error Node internal _initPaths
		// eslint-disable-next-line @typescript-eslint/no-unsafe-call
		module.constructor._initPaths();

		if (!inE2ETests) {
			this.excludeNodes = this.excludeNodes ?? [];
			this.excludeNodes.push('n8n-nodes-base.e2eTest');
		}

		if (!isEnvFeatureEnabled('N8N_ENV_FEAT_DYNAMIC_CREDENTIALS')) {
			this.excludeNodes = this.excludeNodes ?? [];
			this.excludeNodes.push('n8n-nodes-base.dynamicCredentialCheck');
		}

		// Load nodes from `n8n-nodes-base`
		const basePathsToScan = [
			// In case "n8n" package is in same node_modules folder.
			path.join(CLI_DIR, '..'),
			// In case "n8n" package is the root and the packages are
			// in the "node_modules" folder underneath it.
			path.join(CLI_DIR, 'node_modules'),
		];

		for (const nodeModulesDir of basePathsToScan) {
			await this.loadNodesFromNodeModules(nodeModulesDir, 'n8n-nodes-base');
			await this.loadNodesFromNodeModules(nodeModulesDir, '@n8n/n8n-nodes-langchain');
		}

		await this.loadNodesFromCustomDirectories();

		for (const loader of this.moduleRegistry.nodeLoaders) {
			if (loader.packageName in this.loaders) {
				throw new UnexpectedError(
					picocolors.red(`Node loader ${loader.packageName} is already registered.`),
				);
			}
			try {
				await loader.loadAll();
				this.assertNoCredentialTypeConflicts(loader, false);
				this.loaders[loader.packageName] = loader;
			} catch (error) {
				this.logger.error(`Failed to load package "${loader.packageName}"`, {
					error: ensureError(error),
				});
				this.errorReporter.error(error, { extra: { packageName: loader.packageName } });
			}
		}

		await this.postProcessLoaders();
	}

	addPostProcessor(fn: () => Promise<void>) {
		this.postProcessors.push(fn);
	}

	releaseTypes() {
		void this.enqueueRebuild(() => this.releaseTypesNow());
	}

	private releaseTypesNow() {
		this.types = { nodes: [], credentials: [] };
		for (const loader of Object.values(this.loaders)) {
			loader.releaseTypes();
		}
	}

	/**
	 * Returns the current node and credential types.
	 * If types have been released from memory, rebuilds them first, then
	 * releases them after snapshotting.
	 *
	 * WARNING: Holding types in memory is very consuming. Use sparingly and only
	 * where the caller genuinely needs its own copy (e.g. the AI workflow builder
	 * service or the frontend service writing static JSON files).
	 */
	async collectTypes(): Promise<Types> {
		if (this.hasTypes()) return this.snapshotTypes();

		return await this.enqueueRebuild(async () => {
			if (this.hasTypes()) return this.snapshotTypes();

			await this.rebuildRegistry();
			const types = this.snapshotTypes();
			this.releaseTypesNow();
			return types;
		});
	}

	private hasTypes() {
		return this.types.nodes.length > 0 || this.types.credentials.length > 0;
	}

	private snapshotTypes(): Types {
		return { nodes: this.types.nodes, credentials: this.types.credentials };
	}

	private rebuildQueue: Promise<unknown> = Promise.resolve();

	private async enqueueRebuild<T>(task: () => Promise<T> | T): Promise<T> {
		const run = this.rebuildQueue.then(task);
		this.rebuildQueue = run.catch(() => {});
		return await run;
	}

	isKnownNode(type: string) {
		return type in this.known.nodes;
	}

	get loadedCredentials() {
		return this.loaded.credentials;
	}

	get loadedNodes() {
		return this.loaded.nodes;
	}

	get knownCredentials() {
		return this.known.credentials;
	}

	get knownNodes() {
		return this.known.nodes;
	}

	/** The folder of each loader: the folder of a node package, or a custom folder. */
	get loaderDirectories(): string[] {
		return Object.values(this.loaders).flatMap((loader) =>
			loader instanceof DirectoryLoader ? [loader.directory] : [],
		);
	}

	private async loadNodesFromNodeModules(
		nodeModulesDir: string,
		packageName: string,
	): Promise<void> {
		const installedPackagePaths = await glob(packageName, {
			cwd: nodeModulesDir,
			onlyDirectories: true,
			deep: 1,
		});

		for (const packagePath of installedPackagePaths) {
			try {
				await this.runDirectoryLoader(
					LazyPackageDirectoryLoader,
					path.join(nodeModulesDir, packagePath),
				);
			} catch (error) {
				this.logger.error((error as Error).message);
				this.errorReporter.error(error);
			}
		}
	}

	/**
	 * Resolves the node icon file path when loaded from /icons/${packageName}/${iconPath}.
	 *
	 * Using N8N_CUSTOM_EXTENSIONS, nodes can be loaded from any directory outside of CWD='$N8N_USER_FOLDER/.n8n/'.
	 * Custom nodes are loaded by custom-directory-loader.ts using an absolute path, different from the default package-directory-loader.ts.
	 * The icon loading logic for custom nodes seems a bit broken, because icons are resolved by absolute paths encoded in URLs.
	 * Examples when served from `/icons/${packageName}/${iconPath}`:
	 * - '/icons/CUSTOM//home/node/.n8n-custom'
	 * - '/icons/CUSTOM/C:/User/name/.n8n-custom'
	 *
	 * resolveIcon() has a special path.resolve() strategy for custom nodes considering:
	 * - An absolute Linux file path is encoded in the URL using '//'.
	 * - '//' in URLs can be normalized to '/' by proxies, load balancers, etc.
	 * - A Windows file path starts with drive letters like 'C:' not '/'.
	 *
	 * @todo Instead of fixing the broken custom node loading strategy here, make custom-directory-loader.ts also use relative paths.
	 * Besides having different icon loading strategies, encoding an absolute path in URLs seems a security risk.
	 */
	resolveIcon(packageName: string, url: string): string | undefined {
		const isCustom = packageName === CUSTOM_NODES_PACKAGE_NAME;
		const loader = this.loaders[packageName];
		if (!loader || !(loader instanceof DirectoryLoader)) {
			return undefined;
		}

		const resolvePath = (iconPath: string) => {
			return path.resolve(loader.directory, iconPath);
		};

		const resolvePathCustom = (path: string) => {
			if (isWindowsFilePath(path)) return path;
			return path.startsWith('/') ? path : '/' + path;
		};

		const pathPrefix = `/icons/${packageName}/`;
		const urlPath = url.split(/[?#]/, 1)[0];
		const urlFilePath = urlPath.substring(pathPrefix.length);
		if (isCustom && !isWindowsFilePath(urlFilePath)) {
			const relativeFilePath = resolvePath(urlFilePath);
			if (isContainedWithin(loader.directory, relativeFilePath)) {
				return relativeFilePath;
			}
		}

		const filePath = isCustom ? resolvePathCustom(urlFilePath) : resolvePath(urlFilePath);
		return isContainedWithin(loader.directory, filePath) ? filePath : undefined;
	}

	resolveSchema({
		node,
		version,
		resource,
		operation,
	}: {
		node: string;
		version: string;
		resource?: string;
		operation?: string;
	}): string | undefined {
		const nodeDir = this.outputSchemaNodeDir(node, Number(version));
		if (!nodeDir) {
			return undefined;
		}

		return resolveOutputSchemaPath({
			nodeDir,
			version,
			resource,
			operation,
		});
	}

	/**
	 * Schema lookup for mock/pin-data generation: parsed `__schema__` content
	 * with version fallback (same major first, then older, then newer — see the
	 * n8n-core resolver), resolved through `known.nodes` so it works for
	 * community nodes and production installs alike.
	 */
	createOutputSchemaLookup(): OutputSchemaLookup {
		return ({ type, typeVersion, resource, operation, hasOutputParser, parameters }) => {
			const nodeDir = this.outputSchemaNodeDir(type, typeVersion);
			if (!nodeDir) return undefined;

			const properties = this.tryGetVersionedNodeType(type, typeVersion)?.description.properties;
			const discriminators = defaultDiscriminators(properties, { resource, operation });

			return loadOutputSchema({
				nodeDir,
				version: typeVersion,
				...discriminators,
				versionFallback: true,
				variant: hasOutputParser ? OUTPUT_PARSER_SCHEMA_VARIANT : undefined,
				parameters,
				parameterDefaults: getParameterDefaults(properties, discriminators),
			});
		};
	}

	/**
	 * The folder that holds a node's `__schema__`: its source folder, or the
	 * `schemaPath` it declares (relative to the package's `dist/nodes`), so two
	 * nodes that share a source folder can keep separate schemas.
	 */
	private outputSchemaNodeDir(type: string, version: number): string | undefined {
		const nodePath = this.known.nodes[type]?.sourcePath;
		if (!nodePath) return undefined;

		const sourceDir = path.dirname(nodePath);
		const schemaPath = this.tryGetVersionedNodeType(type, version)?.description.schemaPath;
		const nodesRoot = nodePath.match(/^(.*[\\/]dist[\\/]nodes)[\\/]/)?.[1];
		if (!schemaPath || !nodesRoot) return sourceDir;

		const schemaDir = path.join(nodesRoot, schemaPath);
		return isContainedWithin(nodesRoot, schemaDir) ? schemaDir : sourceDir;
	}

	/** Schema previews are best-effort, so a node that cannot load just has no variants. */
	private tryGetVersionedNodeType(type: string, version: number): INodeType | undefined {
		try {
			return NodeHelpers.getVersionedNodeType(this.getNode(type).type, version);
		} catch {
			return undefined;
		}
	}

	getCustomDirectories(): string[] {
		const customDirectories = [this.instanceSettings.customExtensionDir];

		if (process.env[CUSTOM_EXTENSION_ENV] !== undefined) {
			const customExtensionFolders = process.env[CUSTOM_EXTENSION_ENV].split(';');
			customDirectories.push(...customExtensionFolders);
		}

		return customDirectories;
	}

	private async loadNodesFromCustomDirectories(): Promise<void> {
		for (const directory of this.getCustomDirectories()) {
			await this.runDirectoryLoader(CustomDirectoryLoader, directory);
		}
	}

	/**
	 * @param options.rejectCredentialTypeConflicts Throw on a credential type conflict
	 * instead of logging it. Only for a version that a user asks to install: a package
	 * that is already installed must keep loading, so existing workflows keep running.
	 */
	async loadPackage(
		packageName: string,
		options: { rejectCredentialTypeConflicts?: boolean } = {},
	) {
		const finalNodeUnpackedPath = path.join(
			this.instanceSettings.nodesDownloadDir,
			'node_modules',
			packageName,
		);
		return await this.runDirectoryLoader(PackageDirectoryLoader, finalNodeUnpackedPath, {
			credentialTypeConflicts: options.rejectCredentialTypeConflicts ? 'reject' : 'warn',
		});
	}

	async unloadPackage(packageName: string) {
		if (packageName in this.loaders) {
			this.loaders[packageName].reset();
			delete this.loaders[packageName];
		}
	}

	/**
	 * Whether any of the node's credential types may be used to
	 * make a request from a node other than itself.
	 */
	private supportsProxyAuth(description: INodeTypeDescription) {
		if (!description.credentials) return false;

		return description.credentials.some(({ name }) => {
			const credType = this.types.credentials.find((t) => t.name === name);
			if (!credType) {
				this.logger.warn(
					`Failed to load Custom API options for the node "${description.name}": Unknown credential name "${name}"`,
				);
				return false;
			}
			if (credType.authenticate !== undefined) return true;

			return this.extendsProxyAuthBaseType(credType);
		});
	}

	/**
	 * Whether a credential type reaches one of the OAuth base types through its
	 * `extends` chain. Walks the chain transitively (cycle-guarded), since OAuth
	 * credentials often extend a vendor intermediate (e.g. `atlassianOAuth2Api`)
	 * rather than a base type directly.
	 */
	private extendsProxyAuthBaseType(credType: ICredentialType, seen = new Set<string>()): boolean {
		if (!Array.isArray(credType.extends)) return false;

		return credType.extends.some((parentName) => {
			if (['oAuth2Api', 'googleOAuth2Api', 'oAuth1Api'].includes(parentName)) return true;
			if (seen.has(parentName)) return false;
			seen.add(parentName);

			const parent = this.types.credentials.find((t) => t.name === parentName);
			return parent !== undefined && this.extendsProxyAuthBaseType(parent, seen);
		});
	}

	/**
	 * Inject a `Custom API Call` option into `resource` and `operation`
	 * parameters in a latest-version node that supports proxy auth.
	 */
	private injectCustomApiCallOptions() {
		this.types.nodes.forEach((node: INodeTypeDescription) => {
			const isLatestVersion =
				node.defaultVersion === undefined || node.defaultVersion === node.version;

			if (isLatestVersion) {
				if (!this.supportsProxyAuth(node)) return;

				node.properties.forEach((p) => {
					if (
						['resource', 'operation'].includes(p.name) &&
						Array.isArray(p.options) &&
						p.options[p.options.length - 1].name !== CUSTOM_API_CALL_NAME
					) {
						p.options.push({
							name: CUSTOM_API_CALL_NAME,
							value: CUSTOM_API_CALL_KEY,
						});
					}
				});
			}
		});
	}

	private shouldInjectContextEstablishmentHooks() {
		return isEnvFeatureEnabled('N8N_ENV_FEAT_DYNAMIC_CREDENTIALS');
	}

	private injectContextEstablishmentHooks() {
		// Check if the feature is enabled via environment variable
		const isEnabled = this.shouldInjectContextEstablishmentHooks();

		if (!isEnabled) {
			this.logger.debug('Context establishment hooks feature is disabled');
			return;
		}

		const triggerNodes = this.types.nodes.filter((node: INodeTypeDescription) =>
			node.group.includes('trigger'),
		);

		this.logger.debug(
			`Injecting context establishment hooks for ${triggerNodes.length} trigger nodes`,
		);

		triggerNodes.forEach(this.augmentNodeTypeDescription);
	}

	private augmentNodeTypeDescription = (node: INodeTypeDescription) => {
		const hooks = this.executionContextHookRegistry.getHookForTriggerType(node.name);

		if (hooks.length > 0) {
			this.logger.debug(`Found ${hooks.length} hooks for trigger node: ${node.name}`);
		}

		// Only inject hook properties if there are applicable hooks
		if (hooks.length === 0) return;

		// This prevents double-injection if the function is called multiple times on the same node
		if (node.properties.some((p) => p.name === 'executionsHooksVersion')) return;

		// Create a fixedCollection with multipleValues for multiple hook selection
		// Each hook becomes a separate item that can be added multiple times
		const allHookValues: INodeProperties[] = [
			{
				displayName: 'User Identifier',
				name: 'hookName',
				type: 'options',
				noDataExpression: true,
				options: hooks.map((hook) => {
					const displayName = hook.hookDescription.displayName ?? hook.hookDescription.name;
					return {
						name: displayName,
						value: hook.hookDescription.name,
						description: `Use ${displayName} hook`,
					};
				}),
				// No default - force user to explicitly select a hook
				// This ensures hookName is always serialized in the workflow JSON
				default: '',
				description:
					'Configure how n8n extracts the identity token of the user triggering a webhook. It is used to run each execution with the correct user.',
				required: true,
			},
		];

		// Add all hook-specific options with display conditions
		for (const hook of hooks) {
			const hookOptions = hook.hookDescription.options ?? [];
			if (hookOptions.length > 0) {
				for (const hookOption of hookOptions) {
					// Add display condition to show only when this specific hook is selected
					const enhancedOption: INodeProperties = {
						...hookOption,
						displayOptions: {
							...hookOption.displayOptions,
							show: {
								...hookOption.displayOptions?.show,
								hookName: [hook.hookDescription.name],
							},
						},
					};
					allHookValues.push(enhancedOption);
				}
			}
		}

		// Create a hidden version property to track the hooks format version
		const executionsHooksVersion: INodeProperties = {
			displayName: 'Executions Hooks Version',
			name: 'executionsHooksVersion',
			type: 'hidden',
			default: 1,
		};

		// Create the main context establishment hooks property as a fixedCollection
		const contextHooksProperty: INodeProperties = {
			displayName: 'Identify user for end-user credentials',
			name: 'contextEstablishmentHooks',
			type: 'fixedCollection',
			placeholder: 'Add User Identifier',
			default: {},
			typeOptions: {
				multipleValues: true,
				hideEmptyMessage: true,
			},
			options: [
				{
					name: 'hooks',
					displayName: 'Hooks',
					values: allHookValues,
				},
			],
			description:
				'Configure how n8n extracts the identity token of the user triggering a webhook. It is used to run each execution with the correct user.',
		};

		// Create a notice that always appears after the hooks collection
		const contextHooksNotice: INodeProperties = {
			displayName:
				'Configure how n8n extracts the identity token of the user triggering a webhook. It is used to run each execution with the correct user.',
			name: 'contextHooksNotice',
			type: 'notice',
			default: '',
		};

		let index = node.properties.findIndex((p) => p.name === 'options');
		if (index === -1) {
			index = node.properties.length;
		}

		node.properties.splice(index, 0, contextHooksNotice);
		node.properties.splice(index, 0, contextHooksProperty);
		node.properties.splice(index, 0, executionsHooksVersion);
	};

	/**
	 * Run a loader of source files of nodes and credentials in a directory.
	 */
	private async runDirectoryLoader<T extends DirectoryLoader>(
		constructor: Class<T, ConstructorParameters<typeof DirectoryLoader>>,
		dir: string,
		options: { credentialTypeConflicts?: 'reject' | 'warn' } = {},
	) {
		const loader = new constructor(dir, this.excludeNodes, this.includeNodes);
		if (loader instanceof PackageDirectoryLoader && loader.packageName in this.loaders) {
			throw new UserError(
				picocolors.red(
					`nodes package ${loader.packageName} is already loaded.\n Please delete this second copy at path ${dir}`,
				),
			);
		}
		await loader.loadAll();
		if (options.credentialTypeConflicts) {
			this.assertNoCredentialTypeConflicts(loader, options.credentialTypeConflicts === 'reject');
		}
		this.loaders[loader.packageName] = loader;
		return loader;
	}

	/**
	 * Credential types live in one flat namespace (unlike node types, which are
	 * prefixed with the package name). A second definition replaces the first, so
	 * reject the package that comes later, or log a warning when it must keep loading.
	 * @param {boolean} [throwOnConflict=true] Whether to throw an error if a conflict is detected
	 */
	private assertNoCredentialTypeConflicts(loader: NodeLoader, throwOnConflict = true) {
		const conflicts: Record<string, string> = {};

		for (const credentialType of Object.keys(loader.known.credentials)) {
			const owners = Object.values(this.loaders).filter(
				(other) =>
					other.packageName !== loader.packageName &&
					Object.hasOwn(other.known.credentials, credentialType),
			);
			if (owners.length === 0) continue;

			// Every owner must allow the override. Any other owner still blocks the package.
			const blockingOwner = owners.find(
				(owner) =>
					!isAllowedCredentialTypeOverride(credentialType, loader.packageName, owner.packageName),
			);
			if (blockingOwner) {
				conflicts[credentialType] = blockingOwner.packageName;
				continue;
			}

			this.logger.debug(
				`Package "${loader.packageName}" replaces the credential type "${credentialType}" of "${owners[0].packageName}" (allowed override)`,
			);
		}

		if (Object.keys(conflicts).length === 0) return;

		if (throwOnConflict) throw new CredentialTypeConflictError(loader.packageName, conflicts);

		this.logger.warn(
			`Package "${loader.packageName}" declares credential types that already exist: ${formatCredentialTypeConflicts(conflicts)}. The definitions from "${loader.packageName}" replace the existing ones. Ask the package author to rename them.`,
		);
	}

	async postProcessLoaders() {
		await this.enqueueRebuild(async () => await this.rebuildRegistry());
	}

	private async rebuildRegistry() {
		const known: KnownNodesAndCredentials = { nodes: {}, credentials: {} };
		const loaded: LoadedNodesAndCredentials = { nodes: {}, credentials: {} };
		const types: Types = { nodes: [], credentials: [] };

		for (const loader of Object.values(this.loaders)) {
			// Reload types if they were released from memory
			await loader.ensureTypesLoaded();

			// list of node & credential types that will be sent to the frontend
			const { known: loaderKnown, types: loaderTypes, packageName } = loader;
			types.nodes = types.nodes.concat(
				loaderTypes.nodes.map(({ name, ...rest }) => ({
					...rest,
					name: `${packageName}.${name}`,
				})),
			);

			const processedCredentials = loaderTypes.credentials.map((credential) => ({
				...credential,
				properties: injectDomainRestrictionFields(credential),
				supportedNodes:
					loader instanceof PackageDirectoryLoader
						? credential.supportedNodes?.map((nodeName) => `${loader.packageName}.${nodeName}`)
						: undefined,
			}));

			types.credentials = types.credentials.concat(processedCredentials);

			for (const type in loaderKnown.nodes) {
				const { className, sourcePath } = loaderKnown.nodes[type];
				known.nodes[`${packageName}.${type}`] = {
					className,
					sourcePath: loader.resolveSourcePath(sourcePath),
				};
			}

			for (const type in loaderKnown.credentials) {
				const {
					className,
					sourcePath,
					supportedNodes,
					extends: extendsArr,
				} = loaderKnown.credentials[type];
				known.credentials[type] = {
					className,
					sourcePath: loader.resolveSourcePath(sourcePath),
					supportedNodes: supportedNodes?.map((nodeName) => `${loader.packageName}.${nodeName}`),
					extends: extendsArr,
				};
			}
		}

		// Publish the rebuilt registry. Everything below runs synchronously until the
		// post-processor loop, so no reader can observe a half-built registry.
		this.known = known;
		this.loaded = loaded;
		this.types = types;

		// Marked before the tool variants are generated, so each variant gets the mark of its base node.
		this.types.nodes = this.nodeSoftExclude.markDeprecatedVersions(this.types.nodes);
		createAiTools(this.types, this.known);
		createHitlTools(this.types, this.known);

		// Loaders filter base nodes only. Generated tool variants are filtered here.
		// Soft-excluded nodes are filtered here too, because they can change at runtime.
		const isExcluded = (name: string) =>
			this.excludeNodes.includes(name) || this.nodeSoftExclude.isNodeExcluded(name);
		this.types.nodes = this.types.nodes.filter(({ name }) => !isExcluded(name));
		this.types.nodes = this.nodeSoftExclude.removeExcludedVersions(this.types.nodes);
		this.types.nodes = this.nodeSoftExclude.markBlockedVersions(this.types.nodes);
		this.known.nodes = Object.fromEntries(
			Object.entries(this.known.nodes).filter(([name]) => !isExcluded(name)),
		);
		this.known.credentials = Object.fromEntries(
			Object.entries(this.known.credentials).map(([name, credential]) => [
				name,
				{
					...credential,
					supportedNodes: credential.supportedNodes?.filter((node) => !isExcluded(node)),
				},
			]),
		);

		this.injectCustomApiCallOptions();

		this.injectContextEstablishmentHooks();

		for (const postProcessor of this.postProcessors) {
			await postProcessor();
		}
	}

	/** Splits a full node type at its first dot, so the node name keeps any further segments. */
	private splitNodeType(fullNodeType: string): [packageName: string, nodeType: string] {
		const separatorIndex = fullNodeType.indexOf('.');
		if (separatorIndex === -1) return [fullNodeType, ''];
		return [fullNodeType.slice(0, separatorIndex), fullNodeType.slice(separatorIndex + 1)];
	}

	recognizesNode(fullNodeType: string): boolean {
		const [packageName, nodeType] = this.splitNodeType(fullNodeType);
		const { loaders } = this;
		const loader = loaders[packageName];
		return (
			!!loader &&
			nodeType in loader.known.nodes &&
			!this.nodeSoftExclude.isNodeExcluded(fullNodeType)
		);
	}

	getNode(fullNodeType: string): LoadedClass<INodeType | IVersionedNodeType> {
		const [packageName, nodeType] = this.splitNodeType(fullNodeType);
		const { loaders } = this;
		const loader = loaders[packageName];
		// A loader still knows a soft-excluded node, because the exclusion can change at runtime.
		if (!loader || this.nodeSoftExclude.isNodeExcluded(fullNodeType)) {
			throw new UnrecognizedNodeTypeError(packageName, nodeType);
		}
		const loadedNode = loader.getNode(nodeType);
		if (
			this.shouldInjectContextEstablishmentHooks() &&
			'properties' in loadedNode.type.description
		) {
			this.augmentNodeTypeDescription(loadedNode.type.description);
		}
		return loadedNode;
	}

	/** Credential types the package ships, not the ones its nodes use from other packages. */
	getPackageCredentialTypes(packageName: string): string[] {
		return Object.keys(this.loaders[packageName]?.known.credentials ?? {});
	}

	/**
	 * Absolute path of a node's source file. A loader keeps the path relative to
	 * its own package directory, so it must be resolved before any file access.
	 */
	resolveNodeSourcePath(fullNodeType: string, sourcePath: string): string {
		const [packageName] = fullNodeType.split('.');
		const loader = this.loaders[packageName];
		return loader ? loader.resolveSourcePath(sourcePath) : sourcePath;
	}

	getCredential(credentialType: string): LoadedClass<ICredentialType> {
		const { loadedCredentials } = this;

		for (const loader of Object.values(this.loaders)) {
			if (credentialType in loader.known.credentials) {
				const loaded = loader.getCredential(credentialType);
				loaded.type.properties = injectDomainRestrictionFields(loaded.type);
				loadedCredentials[credentialType] = loaded;
			}
		}

		if (credentialType in loadedCredentials) {
			return loadedCredentials[credentialType];
		}

		throw new UnrecognizedCredentialTypeError(credentialType);
	}

	private reloadQueue: Promise<unknown> = Promise.resolve();

	/**
	 * Re-read the files already on disk for a loader and push the updated
	 * descriptions to open editors. Touches no native module, so it works
	 * inside the published image where the file watcher cannot run.
	 *
	 * Serialized here rather than at the call sites, because the endpoint and
	 * the file watcher both reload and can fire on the same save. Concurrent
	 * reloads would interleave reset()/loadAll(), leaving nodes unresolvable.
	 */
	private async reloadLoader(loader: DirectoryLoader) {
		const run = this.reloadQueue.then(async () => {
			this.logger.info(`Hot reload triggered for ${loader.packageName}`);
			try {
				loader.reset();
				await loader.loadAll();
				await this.postProcessLoaders();
				const { Push } = await import('@/push/index.js');
				Container.get(Push).broadcast({ type: 'nodeDescriptionUpdated', data: {} });
			} catch (error) {
				this.logger.error(`Hot reload failed for ${loader.packageName}`, {
					error: ensureError(error),
				});
				throw new UserError(`Hot reload failed for ${loader.packageName}`, { cause: error });
			}
		});
		this.reloadQueue = run.catch(() => {});
		await run;
	}

	/**
	 * Reload nodes from the custom directories on demand, for the dev reload
	 * endpoint. Returns the package names that were reloaded. Throws if any
	 * loader fails, so the endpoint does not report a broken node as reloaded.
	 */
	async reloadCustomNodes() {
		const loaders = Object.values(this.loaders).filter(
			(loader) => loader instanceof CustomDirectoryLoader,
		);

		for (const loader of loaders) {
			await this.reloadLoader(loader);
		}

		return loaders.map((loader) => loader.packageName);
	}

	async setupHotReload() {
		const { default: debounce } = await import('lodash/debounce.js');

		let subscribe: typeof ParcelWatcher.subscribe;
		try {
			({ subscribe } = await import('@parcel/watcher'));
		} catch (error) {
			// No prebuild for this platform (e.g. musl in the official image). File
			// watching is unavailable; POST /rest/dev/reload still works.
			this.logger.warn(
				'File watching for hot reload is unavailable on this platform. Use POST /rest/dev/reload to reload nodes.',
				{ error: ensureError(error) },
			);
			return;
		}

		for (const loader of Object.values(this.loaders)) {
			if (!(loader instanceof DirectoryLoader)) continue;
			const { directory } = loader;
			try {
				await fsPromises.access(directory);
			} catch {
				// If directory doesn't exist, there is nothing to watch
				continue;
			}

			// Already logged inside reloadLoader; swallow so a broken node does not
			// reject into the watcher callback as an unhandled rejection.
			const reloader = debounce(async () => await this.reloadLoader(loader).catch(() => {}), 100);

			// For lazy loaded packages, we need to watch the dist directory
			const watchPaths = loader.isLazyLoaded ? [path.join(directory, 'dist')] : [directory];
			const customNodesRoot = path.join(directory, 'node_modules');

			if (loader.packageName === CUSTOM_NODES_PACKAGE_NAME) {
				const customNodeEntries = await fsPromises.readdir(customNodesRoot, {
					withFileTypes: true,
				});

				// Custom nodes are usually symlinked using npm link. Resolve symlinks to support file watching
				const realCustomNodesPaths = await Promise.all(
					customNodeEntries
						.filter(
							(entry) =>
								(entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.'),
						)
						.map(
							async (entry) =>
								await fsPromises.realpath(path.join(customNodesRoot, entry.name)).catch(() => null),
						),
				);

				watchPaths.push.apply(
					watchPaths,
					realCustomNodesPaths.filter((path): path is string => !!path),
				);
			}

			this.logger.debug('Watching node folders for hot reload', {
				loader: loader.packageName,
				paths: watchPaths,
			});

			for (const watchPath of watchPaths) {
				const onFileEvent: ParcelWatcher.SubscribeCallback = async (_error, events) => {
					if (events.some((event) => event.type !== 'delete')) {
						const modules = Object.keys(require.cache).filter((module) =>
							module.startsWith(watchPath),
						);

						for (const module of modules) {
							delete require.cache[module];
						}
						await reloader();
					}
				};

				// Ignore nested node_modules folders
				const ignore = ['**/node_modules/**/node_modules/**'];

				await subscribe(watchPath, onFileEvent, { ignore });
			}
		}
	}
}
