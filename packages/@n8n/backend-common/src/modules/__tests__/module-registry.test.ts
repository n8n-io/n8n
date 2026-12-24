import { type ModuleInterface, ModuleMetadata, type SystemTaskMetadata } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { mock } from 'vitest-mock-extended';

import type { LicenseState } from '../../license-state';
import { Logger } from '../../logging/logger';
import { MissingModuleError } from '../errors/missing-module.error';
import { ModuleConfusionError } from '../errors/module-confusion.error';
import { ModuleLoadError } from '../errors/module-load.error';
import { getModuleEntryUrl, ModuleRegistry } from '../module-registry';

beforeEach(() => {
	vi.resetAllMocks();
	process.env = {};
	Container.reset();
});

describe('getModuleEntryUrl', () => {
	it.each([
		['community module', false, '/insights/insights.module.js'],
		['enterprise module', true, '/insights.ee/insights.module.js'],
	])('should return a file URL for a %s', (_, isEnterprise, expectedPathSuffix) => {
		const url = new URL(
			getModuleEntryUrl(path.join(process.cwd(), 'dist', 'modules'), 'insights', isEnterprise),
		);

		expect(url.protocol).toBe('file:');
		expect(url.pathname.endsWith(expectedPathSuffix)).toBe(true);
	});
});

describe('getPrometheusMetricsCollectors', () => {
	it('loads collectors only on demand and only from active modules', async () => {
		@Service()
		class Collector {
			enabled = true;
			init = vi.fn();
		}
		const load = vi.fn(async () => [Collector]);
		@Service()
		class TestModule implements ModuleInterface {
			prometheusMetrics = load;
		}
		const metadata = new ModuleMetadata();
		metadata.register('insights', { class: TestModule });
		metadata.register('agents', { class: TestModule });
		metadata.register('sso-oidc', { class: TestModule, licenseFlag: 'feat:oidc' });
		metadata.register('mcp', { class: TestModule, instanceTypes: ['worker'] });
		const license = mock<LicenseState>();
		license.isLicensed.mockReturnValue(false);
		const registry = new ModuleRegistry(metadata, license, mock(), mock(), mock());

		await registry.initModules('main', ['insights', 'sso-oidc', 'mcp']);
		expect(load).not.toHaveBeenCalled();
		const collectors = await registry.getPrometheusMetricsCollectors();
		expect(collectors).toHaveLength(1);
		expect(collectors[0]).toBe(Container.get(Collector));
		expect(load).toHaveBeenCalledTimes(1);
	});
});

describe('eligibleModules', () => {
	it('should not include opt-in modules by default', () => {
		const eligible = Container.get(ModuleRegistry).eligibleModules;
		expect(eligible).not.toContain('engine-v2');
		expect(eligible).not.toContain('durable-leases');
	});

	it('should initialize execution-ledger before execution-limits by default', () => {
		const eligible = Container.get(ModuleRegistry).eligibleModules;
		expect(eligible.indexOf('execution-ledger')).toBeGreaterThanOrEqual(0);
		expect(eligible.indexOf('execution-ledger')).toBeLessThan(eligible.indexOf('execution-limits'));
	});

	it('should include durable-leases when N8N_ENABLED_MODULES names it', () => {
		process.env.N8N_ENABLED_MODULES = 'durable-leases';
		expect(Container.get(ModuleRegistry).eligibleModules).toContain('durable-leases');
	});

	it('should not include model-catalog by default', () => {
		expect(Container.get(ModuleRegistry).eligibleModules).not.toContain('model-catalog');
	});

	it('should include model-catalog when N8N_ENABLED_MODULES names it', () => {
		process.env.N8N_ENABLED_MODULES = 'model-catalog';
		expect(Container.get(ModuleRegistry).eligibleModules).toContain('model-catalog');
	});

	it('should include policy-infrastructure by default', () => {
		expect(Container.get(ModuleRegistry).eligibleModules).toContain('policy-infrastructure');
	});

	it('should list inbound-auth-core before the modules that inject its contracts', () => {
		const eligible = Container.get(ModuleRegistry).eligibleModules;
		const core = eligible.indexOf('inbound-auth-core');

		expect(core).toBeGreaterThanOrEqual(0);
		for (const consumer of ['oauth-server', 'mcp', 'token-exchange'] as const) {
			expect(eligible).toContain(consumer);
			expect(eligible.indexOf(consumer)).toBeGreaterThan(core);
		}
	});

	it('should allow opting out of policy-infrastructure via env var', () => {
		process.env.N8N_DISABLED_MODULES = 'policy-infrastructure';
		expect(Container.get(ModuleRegistry).eligibleModules).not.toContain('policy-infrastructure');
	});

	it('should not include the deprecated chat-hub module by default', () => {
		expect(Container.get(ModuleRegistry).eligibleModules).not.toContain('chat-hub');
	});

	it('should allow opting back into chat-hub via env var', () => {
		process.env.N8N_ENABLED_MODULES = 'chat-hub';
		expect(Container.get(ModuleRegistry).eligibleModules).toContain('chat-hub');
	});

	it.each([
		'skills',
		'instance-ai',
		'knowledge',
		'agents',
		'agent-evals',
		'inbox',
		'promotions',
		'type-availability-policies',
		'execution-ledger',
		'execution-limits',
		'custom-fields',
	])('should include %s by default', (moduleName) => {
		expect(Container.get(ModuleRegistry).eligibleModules).toContain(moduleName);
	});

	it.each([
		'instance-ai',
		'knowledge',
		'agents',
		'agent-evals',
		'inbox',
		'promotions',
		'type-availability-policies',
		'execution-ledger',
		'execution-limits',
	])('should allow opting out of the default %s module via env var', (moduleName) => {
		process.env.N8N_DISABLED_MODULES = moduleName;
		expect(Container.get(ModuleRegistry).eligibleModules).not.toContain(moduleName);
	});

	describe('skills and agents', () => {
		it('should keep skills eligible and warn once when skills is disabled but agents is not', () => {
			process.env.N8N_DISABLED_MODULES = 'skills';
			const warn = vi.spyOn(Container.get(Logger), 'warn').mockImplementation(() => {});
			const registry = Container.get(ModuleRegistry);

			const eligible = registry.eligibleModules;
			// Read twice: the warning is logged only once.
			expect(registry.eligibleModules).toEqual(eligible);

			expect(eligible).toContain('skills');
			expect(eligible.indexOf('skills')).toBeLessThan(eligible.indexOf('agents'));
			expect(warn).toHaveBeenCalledTimes(1);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('"agents" module'));
		});

		it('should still apply the other disabled modules when it keeps skills', () => {
			process.env.N8N_DISABLED_MODULES = 'skills,insights';
			vi.spyOn(Container.get(Logger), 'warn').mockImplementation(() => {});

			const eligible = Container.get(ModuleRegistry).eligibleModules;

			expect(eligible).toContain('skills');
			expect(eligible).not.toContain('insights');
		});

		it('should allow opting out of skills when agents is disabled too', () => {
			process.env.N8N_DISABLED_MODULES = 'skills,agents';
			const warn = vi.spyOn(Container.get(Logger), 'warn').mockImplementation(() => {});

			const eligible = Container.get(ModuleRegistry).eligibleModules;

			expect(eligible).not.toContain('skills');
			expect(eligible).not.toContain('agents');
			expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('cannot be disabled'));
		});
	});

	it('should warn once for each module that runs without a disabled module of a legacy requirement', () => {
		process.env.N8N_DISABLED_MODULES = 'inbox';
		const warn = vi.spyOn(Container.get(Logger), 'warn').mockImplementation(() => {});
		const registry = Container.get(ModuleRegistry);

		expect(registry.eligibleModules).not.toContain('inbox');
		expect(registry.eligibleModules).toContain('workflow-reviews');

		const warnings = warn.mock.calls.map(([message]) => message);
		expect(warnings).toEqual(
			['instance-ai', 'workflow-reviews', 'promotions'].map((name) =>
				expect.stringContaining(`The "${name}" module requires the "inbox" module`),
			),
		);
	});

	it('should initialize custom MCP servers by default, after the OAuth server', () => {
		const eligible = Container.get(ModuleRegistry).eligibleModules;
		expect(eligible).toContain('mcp-servers');
		expect(eligible.indexOf('oauth-server')).toBeLessThan(eligible.indexOf('mcp-servers'));
		expect(eligible.indexOf('inbound-auth-core')).toBeLessThan(eligible.indexOf('mcp-servers'));
	});

	it('should not initialize custom MCP servers when they are disabled via env var', () => {
		process.env.N8N_DISABLED_MODULES = 'mcp-servers';
		expect(Container.get(ModuleRegistry).eligibleModules).not.toContain('mcp-servers');
	});

	it('should initialize knowledge before agents', () => {
		const eligible = Container.get(ModuleRegistry).eligibleModules;
		expect(eligible.indexOf('knowledge')).toBeLessThan(eligible.indexOf('agents'));
	});

	it('should consider a module ineligible if it was disabled via env var', () => {
		process.env.N8N_DISABLED_MODULES = 'insights';
		expect(Container.get(ModuleRegistry).eligibleModules).toEqual([
			'policy-infrastructure',
			'inbound-auth-core',
			'external-secrets',
			'community-packages',
			'data-table',
			'oauth-server',
			'skills',
			'mcp-registry',
			'mcp-guard',
			'type-availability-policies',
			'otel',
			'knowledge',
			'agents',
			'mcp-servers',
			'dynamic-credentials',
			'inbox',
			'breaking-changes',
			'instance-ai',
			'mcp',
			'service-accounts',
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			'mcp-discovery',
			// EOF Experiment cleanup
			'provisioning',
			'redaction',
			'source-control',
			'sso-oidc',
			'sso-saml',
			'log-streaming',
			'ldap',
			'quick-connect',
			'workflow-builder',
			'favorites',
			'instance-registry',
			'token-exchange',
			'instance-version-history',
			'encryption-key-manager',
			'oauth-jwe',
			'n8n-packages',
			'runtime-credentials',
			'workflow-reviews',
			'promotions',
			'hardening-rules',
			'agent-evals',
			'scim',
			'execution-ledger',
			'execution-limits',
			'custom-fields',
		]);
	});

	it('should consider a module eligible if it was enabled via env var', () => {
		process.env.N8N_ENABLED_MODULES = 'engine-v2';
		expect(Container.get(ModuleRegistry).eligibleModules).toEqual([
			'policy-infrastructure',
			'inbound-auth-core',
			'insights',
			'external-secrets',
			'community-packages',
			'data-table',
			'oauth-server',
			'skills',
			'mcp-registry',
			'mcp-guard',
			'type-availability-policies',
			'otel',
			'knowledge',
			'agents',
			'mcp-servers',
			'engine-v2',
			'dynamic-credentials',
			'inbox',
			'breaking-changes',
			'instance-ai',
			'mcp',
			'service-accounts',
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			'mcp-discovery',
			// EOF Experiment cleanup
			'provisioning',
			'redaction',
			'source-control',
			'sso-oidc',
			'sso-saml',
			'log-streaming',
			'ldap',
			'quick-connect',
			'workflow-builder',
			'favorites',
			'instance-registry',
			'token-exchange',
			'instance-version-history',
			'encryption-key-manager',
			'oauth-jwe',
			'n8n-packages',
			'runtime-credentials',
			'workflow-reviews',
			'promotions',
			'hardening-rules',
			'agent-evals',
			'scim',
			'execution-ledger',
			'execution-limits',
			'custom-fields',
		]);
	});

	it('should throw `ModuleConfusionError` if a module is both enabled and disabled', () => {
		process.env.N8N_ENABLED_MODULES = 'insights';
		process.env.N8N_DISABLED_MODULES = 'insights';
		expect(() => Container.get(ModuleRegistry).eligibleModules).toThrow(ModuleConfusionError);
	});
});

describe('loadModules', () => {
	it('should load entities defined by modules', async () => {
		const FirstEntity = class FirstEntityClass {};
		const SecondEntity = class SecondEntityClass {};

		const ModuleClass = {
			entities: vi.fn().mockReturnValue([FirstEntity, SecondEntity]),
		};
		const moduleMetadata = mock<ModuleMetadata>({
			getClasses: vi.fn().mockReturnValue([ModuleClass]),
		});

		Container.get = vi.fn().mockReturnValue(ModuleClass);
		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.loadModules([]);

		expect(moduleRegistry.entities).toEqual([FirstEntity, SecondEntity]);
	});

	it('should load no entities if none are defined by modules', async () => {
		const ModuleClass = { entities: vi.fn().mockReturnValue([]) };
		const moduleMetadata = mock<ModuleMetadata>({
			getClasses: vi.fn().mockReturnValue([ModuleClass]),
		});

		Container.get = vi.fn().mockReturnValue(ModuleClass);
		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.loadModules([]);

		expect(moduleRegistry.entities).toEqual([]);
	});

	describe('packaged modules', () => {
		const newRegistry = () => {
			const ModuleClass = { entities: vi.fn().mockReturnValue([]) };
			const moduleMetadata = mock<ModuleMetadata>({
				getClasses: vi.fn().mockReturnValue([ModuleClass]),
			});
			Container.get = vi.fn().mockReturnValue(ModuleClass);

			return new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());
		};

		it('should load a module from the manifest instead of the filesystem', async () => {
			const importPackagedModule = vi.fn().mockResolvedValue({});
			const moduleRegistry = newRegistry();
			moduleRegistry.registerPackagedModules({ insights: importPackagedModule });

			await moduleRegistry.loadModules(['insights']);

			expect(importPackagedModule).toHaveBeenCalledTimes(1);
		});

		it('should wrap a packaged module import failure', async () => {
			const importError = new Error('Package import failed');
			const moduleRegistry = newRegistry();
			moduleRegistry.registerPackagedModules({
				insights: vi.fn().mockRejectedValue(importError),
			});

			const loading = moduleRegistry.loadModules(['insights']);

			await expect(loading).rejects.toThrow(ModuleLoadError);
			await expect(loading).rejects.toThrow(importError.message);
		});

		it('should use the filesystem route for a module that is not in the manifest', async () => {
			const importPackagedModule = vi.fn().mockResolvedValue({});
			const moduleRegistry = newRegistry();
			moduleRegistry.registerPackagedModules({ insights: importPackagedModule });

			await expect(moduleRegistry.loadModules(['otel'])).rejects.toThrow(MissingModuleError);
			expect(importPackagedModule).not.toHaveBeenCalled();
		});

		it('should load an eligible packaged module', async () => {
			const importPackagedModule = vi.fn().mockResolvedValue({});
			const moduleRegistry = newRegistry();
			vi.spyOn(moduleRegistry, 'eligibleModules', 'get').mockReturnValue(['insights']);
			moduleRegistry.registerPackagedModules({ insights: importPackagedModule });

			await moduleRegistry.loadModules();

			expect(importPackagedModule).toHaveBeenCalledTimes(1);
		});

		it('should not load an ineligible packaged module', async () => {
			const importPackagedModule = vi.fn().mockResolvedValue({});
			const moduleRegistry = newRegistry();
			vi.spyOn(moduleRegistry, 'eligibleModules', 'get').mockReturnValue([]);
			moduleRegistry.registerPackagedModules({ insights: importPackagedModule });

			await moduleRegistry.loadModules();

			expect(importPackagedModule).not.toHaveBeenCalled();
		});
	});

	describe('entrypoint resolution', () => {
		const MISSING_DEPENDENCY = 'n8n-fixture-absent-dependency';

		let tmpDir: string;
		let originalArgv1: string;

		/** Writes `<modulesDir>/<dirName>/<moduleName>.module.js`. */
		const writeEntrypoint = async (
			dirName: string,
			moduleName: string,
			contents: string,
			packageJson?: string,
		) => {
			const moduleDir = path.join(tmpDir, 'dist', 'modules', dirName);
			await fs.mkdir(moduleDir, { recursive: true });
			await fs.writeFile(path.join(moduleDir, `${moduleName}.module.js`), contents);
			if (packageJson) await fs.writeFile(path.join(moduleDir, 'package.json'), packageJson);
		};

		const loadModule = async (moduleName: string) => {
			const moduleMetadata = mock<ModuleMetadata>({ getClasses: vi.fn().mockReturnValue([]) });
			const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			return await moduleRegistry.loadModules([moduleName as any]);
		};

		beforeAll(async () => {
			tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'n8n-module-registry-'));

			// Mark the tree as CommonJS, so each entrypoint below is evaluated as CJS
			// unless its own directory says otherwise.
			await fs.writeFile(path.join(tmpDir, 'package.json'), '{ "type": "commonjs" }');

			// Entrypoints that are present but cannot resolve a dependency. This is what
			// an incomplete install produces. CommonJS reports `MODULE_NOT_FOUND`, ESM
			// reports `ERR_MODULE_NOT_FOUND` with no `url`, so neither may be mistaken
			// for an absent entrypoint.
			await writeEntrypoint(
				'cjs-module',
				'cjs-module',
				`require(${JSON.stringify(MISSING_DEPENDENCY)});\n`,
			);
			await writeEntrypoint(
				'esm-module',
				'esm-module',
				`import ${JSON.stringify(MISSING_DEPENDENCY)};\n`,
				'{ "type": "module" }',
			);

			// A module that lives only in the enterprise directory.
			await writeEntrypoint('ee-module.ee', 'ee-module', 'module.exports = {};\n');
			await writeEntrypoint(
				'ee-broken-module.ee',
				'ee-broken-module',
				`require(${JSON.stringify(MISSING_DEPENDENCY)});\n`,
			);
		});

		afterAll(async () => {
			await fs.rm(tmpDir, { recursive: true, force: true });
		});

		beforeEach(() => {
			originalArgv1 = process.argv[1];
			// `n8n` is not a dependency of this package, so `loadModules` falls back to
			// deriving `modulesDir` from the n8n binary path, two levels up.
			process.argv[1] = path.join(tmpDir, 'bin', 'n8n');
		});

		afterEach(() => {
			process.argv[1] = originalArgv1;
		});

		it.each(['cjs-module', 'esm-module'])(
			'should report the missing dependency of a %s entrypoint, not the enterprise fallback path',
			async (moduleName) => {
				const loading = loadModule(moduleName);

				// The user must see the dependency that could not be resolved. Retrying
				// with the `.ee` path - a directory that never existed - would replace it
				// with a "cannot find module" error and send the user looking for a
				// naming mistake.
				await expect(loading).rejects.toThrow(ModuleLoadError);
				await expect(loading).rejects.toThrow(MISSING_DEPENDENCY);
				await expect(loading).rejects.not.toThrow(`${moduleName}.ee`);
			},
		);

		it('should fall back to the enterprise directory when only that entrypoint exists', async () => {
			await expect(loadModule('ee-module')).resolves.not.toThrow();
		});

		it('should report a missing dependency of an enterprise entrypoint', async () => {
			const loading = loadModule('ee-broken-module');

			await expect(loading).rejects.toThrow(ModuleLoadError);
			await expect(loading).rejects.toThrow(MISSING_DEPENDENCY);
			await expect(loading).rejects.not.toThrow('ee-broken-module/ee-broken-module.module.js');
		});

		it('should throw `MissingModuleError` if neither entrypoint exists', async () => {
			const loading = loadModule('absent-module');
			await expect(loading).rejects.toThrow(MissingModuleError);
			await expect(loading).rejects.toThrow('absent-module/absent-module.module.js');
			await expect(loading).rejects.not.toThrow('absent-module.ee');
		});
	});
});

describe('initModules', () => {
	it('should init module if it has no feature flag', async () => {
		const ModuleClass = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi
				.fn()
				.mockReturnValue([['test-module', { licenseFlag: undefined, class: ModuleClass }]]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		expect(ModuleClass.init).toHaveBeenCalled();
	});

	it('should register the system tasks returned by a module', async () => {
		const TaskClass = class TestTask {};
		const ModuleClass = { init: vi.fn(), systemTasks: vi.fn().mockReturnValue([TaskClass]) };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi
				.fn()
				.mockReturnValue([['test-module', { licenseFlag: undefined, class: ModuleClass }]]),
		});
		const systemTaskMetadata = mock<SystemTaskMetadata>();
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(
			moduleMetadata,
			mock(),
			mock(),
			mock(),
			systemTaskMetadata,
		);

		await moduleRegistry.initModules('main');

		expect(ModuleClass.systemTasks).toHaveBeenCalled();
		expect(systemTaskMetadata.register).toHaveBeenCalledTimes(1);
		expect(systemTaskMetadata.register).toHaveBeenCalledWith(TaskClass);
	});

	it('should init module if it is licensed', async () => {
		const ModuleClass = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi
				.fn()
				.mockReturnValue([
					['test-module', { licenseFlag: 'feat:testFeature', class: ModuleClass }],
				]),
		});
		const licenseState = mock<LicenseState>({ isLicensed: vi.fn().mockReturnValue(true) });
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, licenseState, mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		expect(ModuleClass.init).toHaveBeenCalled();
	});

	it('should skip init for unlicensed module', async () => {
		const ModuleClass = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi
				.fn()
				.mockReturnValue([
					['test-module', { licenseFlag: 'feat:testFeature', class: ModuleClass }],
				]),
		});
		const licenseState = mock<LicenseState>({ isLicensed: vi.fn().mockReturnValue(false) });
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, licenseState, mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		expect(ModuleClass.init).not.toHaveBeenCalled();
	});

	it('should init a module when the module of a legacy requirement is unlicensed', async () => {
		const agents = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([
				['skills', { licenseFlag: 'feat:testFeature', class: {} }],
				['agents', { class: agents }],
			]),
		});
		const licenseState = mock<LicenseState>({ isLicensed: vi.fn().mockReturnValue(false) });
		Container.get = vi.fn().mockReturnValue(agents);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, licenseState, mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		expect(agents.init).toHaveBeenCalled();
		expect(moduleRegistry.isActive('agents')).toBe(true);
	});

	it('should init a module when a module that it requires is not loaded', async () => {
		const agents = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([['agents', { class: agents }]]),
		});
		Container.get = vi.fn().mockReturnValue(agents);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		expect(agents.init).toHaveBeenCalled();
	});

	it('should init only the listed modules when given a list', async () => {
		const ListedModule = { init: vi.fn() };
		const OtherModule = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([
				['insights', { class: ListedModule }],
				['mcp', { class: OtherModule }],
			]),
		});
		Container.get = vi.fn().mockImplementation((moduleClass: unknown) => moduleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.initModules('main', ['insights']);

		expect(ListedModule.init).toHaveBeenCalled();
		expect(OtherModule.init).not.toHaveBeenCalled();
		expect(moduleRegistry.getActiveModules()).toEqual(['insights']);
	});

	it('should accept module without `init` method', async () => {
		const ModuleClass = {};
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi
				.fn()
				.mockReturnValue([['test-module', { licenseFlag: undefined, class: ModuleClass }]]),
		});

		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		await expect(moduleRegistry.initModules('main')).resolves.not.toThrow();
	});

	it('registers settings', async () => {
		// ARRANGE
		const moduleName = 'test-module';
		const moduleSettings = { foo: 1 };
		const ModuleClass: ModuleInterface = {
			init: vi.fn(),
			settings: vi.fn().mockReturnValue(moduleSettings),
		};
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([[moduleName, { class: ModuleClass }]]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		// ACT
		await moduleRegistry.initModules('main');

		// ASSERT
		expect(ModuleClass.settings).toHaveBeenCalled();
		expect(moduleRegistry.settings.has(moduleName)).toBe(true);
		expect(moduleRegistry.settings.get(moduleName)).toBe(moduleSettings);
	});

	it('activates module with settings', async () => {
		// ARRANGE
		const moduleName = 'test-module';
		const moduleSettings = { foo: 1 };
		const ModuleClass: ModuleInterface = {
			init: vi.fn(),
			settings: vi.fn().mockReturnValue(moduleSettings),
		};
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([[moduleName, { class: ModuleClass }]]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		// ACT
		await moduleRegistry.initModules('main');

		// ASSERT
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect(moduleRegistry.isActive(moduleName as any)).toBe(true);
		expect(moduleRegistry.getActiveModules()).toEqual([moduleName]);
	});

	it('activates module without settings', async () => {
		// ARRANGE
		const moduleName = 'test-module';
		const ModuleClass: ModuleInterface = {
			init: vi.fn(),
		};
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([[moduleName, { class: ModuleClass }]]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		// ACT
		await moduleRegistry.initModules('main');

		// ASSERT
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect(moduleRegistry.isActive(moduleName as any)).toBe(true);
		expect(moduleRegistry.getActiveModules()).toEqual([moduleName]);
	});

	it('registers context for module with `context` method', async () => {
		// ARRANGE
		const moduleName = 'test-module';
		const moduleContext = { proxy: 'test-proxy', config: { enabled: true } };
		const ModuleClass: ModuleInterface = {
			init: vi.fn(),
			context: vi.fn().mockReturnValue(moduleContext),
		};
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([[moduleName, { class: ModuleClass }]]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		// ACT
		await moduleRegistry.initModules('main');

		// ASSERT
		expect(ModuleClass.context).toHaveBeenCalled();
		expect(moduleRegistry.context.has(moduleName)).toBe(true);
		expect(moduleRegistry.context.get(moduleName)).toBe(moduleContext);
	});

	it('does not register context for module without `context` method', async () => {
		// ARRANGE
		const moduleName = 'test-module';
		const ModuleClass: ModuleInterface = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([[moduleName, { class: ModuleClass }]]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		// ACT
		await moduleRegistry.initModules('main');

		// ASSERT
		expect(moduleRegistry.context.has(moduleName)).toBe(false);
	});

	it('should init module with matching instance type', async () => {
		const ModuleClass = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi
				.fn()
				.mockReturnValue([
					['test-module', { instanceTypes: ['main', 'worker'], class: ModuleClass }],
				]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		expect(ModuleClass.init).toHaveBeenCalled();
	});

	it('should skip init for module with non-matching instance type', async () => {
		const ModuleClass = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi
				.fn()
				.mockReturnValue([['test-module', { instanceTypes: ['worker'], class: ModuleClass }]]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);

		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.initModules('main');

		expect(ModuleClass.init).not.toHaveBeenCalled();
	});
});

describe('nodeLoaders', () => {
	it('should collect node loaders defined by modules', async () => {
		const TEST_LOADER = { packageName: 'test-loader' };
		const ModuleClass = {
			entities: vi.fn().mockReturnValue([]),
			nodeLoaders: vi.fn().mockResolvedValue([TEST_LOADER]),
		};
		const moduleMetadata = mock<ModuleMetadata>({
			getClasses: vi.fn().mockReturnValue([ModuleClass]),
		});
		Container.get = vi.fn().mockReturnValue(ModuleClass);
		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.loadModules([]); // empty to skip dynamic imports

		expect(moduleRegistry.nodeLoaders).toEqual([TEST_LOADER]);
	});
});

describe('registerFoldSteps', () => {
	it('should invoke registerFoldSteps on modules that define it and skip the rest', async () => {
		const WithFoldSteps = {
			registerFoldSteps: vi.fn().mockResolvedValue(undefined),
		};
		const WithoutFoldSteps = {};
		const moduleMetadata = mock<ModuleMetadata>({
			getClasses: vi.fn().mockReturnValue([WithFoldSteps, WithoutFoldSteps]),
		});
		Container.get = vi.fn().mockImplementation((moduleClass: unknown) => moduleClass);
		const moduleRegistry = new ModuleRegistry(moduleMetadata, mock(), mock(), mock(), mock());

		await moduleRegistry.registerFoldSteps();

		expect(WithFoldSteps.registerFoldSteps).toHaveBeenCalledTimes(1);
	});
});
