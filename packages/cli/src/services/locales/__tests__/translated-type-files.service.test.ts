import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import { CustomDirectoryLoader, PackageDirectoryLoader } from 'n8n-core';
import type { InstanceSettings, Types } from 'n8n-core';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ICredentialType, INodeTypeDescription } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { LocalesService } from '../locales.service';
import { NodeTranslationsService } from '../node-translations.service';
import { TranslatedTypeFilesService } from '../translated-type-files.service';

const node = (name: string, displayName: string) =>
	({
		displayName,
		name,
		description: `Use ${displayName}`,
		version: 1,
		properties: [{ displayName: 'Resource', name: 'resource', type: 'string', default: '' }],
	}) as INodeTypeDescription;

const TYPES: Types = {
	nodes: [
		node('n8n-nodes-base.gmail', 'Gmail'),
		node('n8n-nodes-base.gmailTool', 'Gmail Tool'),
		node('@n8n/n8n-nodes-langchain.agent', 'AI Agent'),
		node('n8n-nodes-base.slack', 'Slack'),
	],
	credentials: [
		{
			name: 'gmailOAuth2',
			displayName: 'Gmail OAuth2 API',
			properties: [{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' }],
		} as ICredentialType,
	],
};

describe('TranslatedTypeFilesService', () => {
	let rootDir: string;
	let localesDir: string;
	let typesDir: string;
	let logger: ReturnType<typeof mock<Logger>>;
	let localesService: LocalesService;
	let loadNodesAndCredentials: ReturnType<typeof mock<LoadNodesAndCredentials>>;
	let service: TranslatedTypeFilesService;

	const writeLocaleFile = (relativePath: string, content: unknown) => {
		const file = path.join(localesDir, relativePath);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
	};

	const readTypeFile = (fileName: string) =>
		JSON.parse(readFileSync(path.join(typesDir, fileName), 'utf-8')) as Array<{
			name: string;
			displayName: string;
			properties: Array<{ name: string; displayName: string }>;
		}>;

	const displayNames = (fileName: string) =>
		readTypeFile(fileName).map(({ displayName }) => displayName);

	const messages = (level: 'warn' | 'info') => logger[level].mock.calls.map(([message]) => message);

	beforeEach(() => {
		rootDir = mkdtempSync(path.join(tmpdir(), 'n8n-translated-types-test-'));
		localesDir = path.join(rootDir, 'locales');
		const staticCacheDir = path.join(rootDir, 'cache');
		typesDir = path.join(staticCacheDir, 'types');
		mkdirSync(localesDir);
		mkdirSync(typesDir, { recursive: true });

		logger = mock<Logger>();
		const instanceSettings = mock<InstanceSettings>({ staticCacheDir });
		const nodeTranslationsService = new NodeTranslationsService(logger);
		localesService = new LocalesService(
			logger,
			mock<GlobalConfig>({ localization: { defaultLocale: 'en', localesDir } }),
			instanceSettings,
			nodeTranslationsService,
		);
		loadNodesAndCredentials = mock<LoadNodesAndCredentials>({
			// A tool variant is not a node of a package
			recognizesNode: (type: string) => !type.endsWith('Tool'),
		});
		loadNodesAndCredentials.loaders = {};
		service = new TranslatedTypeFilesService(
			logger,
			instanceSettings,
			localesService,
			nodeTranslationsService,
			loadNodesAndCredentials,
		);
	});

	afterEach(() => {
		rmSync(rootDir, { recursive: true, force: true });
	});

	it('writes one translated copy of the type files for each language', async () => {
		writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', {
			header: { displayName: 'Correo Gmail' },
			nodeView: { 'resource.displayName': 'Recurso', 'removed.displayName': 'Eliminado' },
		});
		writeLocaleFile('es/nodes/n8n-nodes-base.gmailTool.json', {
			header: { displayName: 'Herramienta Gmail' },
		});
		writeLocaleFile('es/nodes/@n8n/n8n-nodes-langchain.agent.json', {
			header: { displayName: 'Agente de IA' },
		});
		writeLocaleFile('es/nodes/n8n-nodes-base.notInstalled.json', {});
		writeLocaleFile('es/credentials/gmailOAuth2.json', {
			'clientId.displayName': 'ID de cliente',
		});
		mkdirSync(path.join(localesDir, 'de'));
		await localesService.loadFromDir(localesDir);

		await service.write(TYPES);

		expect(readdirSync(typesDir).sort()).toEqual([
			'credentials.de.json',
			'credentials.es.json',
			'nodes.de.json',
			'nodes.es.json',
		]);
		expect(displayNames('nodes.es.json')).toEqual([
			'Correo Gmail',
			'Gmail Tool',
			'Agente de IA',
			'Slack',
		]);
		expect(readTypeFile('nodes.es.json')[0].properties).toEqual([
			{ displayName: 'Recurso', name: 'resource', type: 'string', default: '' },
		]);
		expect(readTypeFile('credentials.es.json')[0].properties[0].displayName).toBe('ID de cliente');
		// A language without node files gets a copy with the English text
		expect(readTypeFile('nodes.de.json')).toEqual(TYPES.nodes);
		expect(readTypeFile('credentials.de.json')).toEqual(TYPES.credentials);
		expect(messages('info')).toEqual([
			'Applied the node translations of the locale "de". Files that match no installed node or credential type: 0. Keys that match no parameter: 0. English texts that match no parameter: 0.',
			'Applied the node translations of the locale "es". Files that match no installed node or credential type: 2 (nodes/n8n-nodes-base.gmailTool.json, nodes/n8n-nodes-base.notInstalled.json). Keys that match no parameter: 1. English texts that match no parameter: 0.',
		]);
		expect(messages('warn')).toEqual([]);
	});

	it('shows English text for a file that n8n must not use, and names the file in the log', async () => {
		const outsideFile = path.join(rootDir, 'outside.json');
		writeFileSync(outsideFile, '{"header":{"displayName":"Fuera"}}');
		writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{ not json');
		writeLocaleFile('es/nodes/@n8n/n8n-nodes-langchain.agent.json', '["an array"]');
		symlinkSync(outsideFile, path.join(localesDir, 'es/nodes/n8n-nodes-base.slack.json'));
		await localesService.loadFromDir(localesDir);

		await service.write(TYPES);

		expect(displayNames('nodes.es.json')).toEqual(['Gmail', 'Gmail Tool', 'AI Agent', 'Slack']);
		const nodesDir = path.join(localesDir, 'es/nodes');
		expect(messages('warn')).toEqual([
			`Skipped the translation file "${path.join(nodesDir, '@n8n/n8n-nodes-langchain.agent.json')}", because it is not a JSON object. Its text shows in English.`,
			`Skipped the translation file "${path.join(nodesDir, 'n8n-nodes-base.gmail.json')}", because n8n could not read it. Its text shows in English.`,
			`Skipped the translation file "${path.join(nodesDir, 'n8n-nodes-base.slack.json')}", because its real path is outside its folder. Its text shows in English.`,
		]);
	});

	it('removes the copies of a language that is not available any more', async () => {
		for (const fileName of [
			'nodes.json',
			'node-versions.json',
			'credentials.json',
			'nodes.fr.json',
			'credentials.fr.json',
		]) {
			writeFileSync(path.join(typesDir, fileName), '[]');
		}
		mkdirSync(path.join(localesDir, 'es'));
		await localesService.loadFromDir(localesDir);

		await service.write(TYPES);

		expect(readdirSync(typesDir).sort()).toEqual([
			'credentials.es.json',
			'credentials.json',
			'node-versions.json',
			'nodes.es.json',
			'nodes.json',
		]);
	});

	it('uses the files of the latest load of the locales folder', async () => {
		writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', { header: { displayName: 'Correo' } });
		await localesService.loadFromDir(localesDir);
		rmSync(path.join(localesDir, 'es/nodes'), { recursive: true });
		await localesService.loadFromDir(localesDir);

		await service.write(TYPES);

		expect(displayNames('nodes.es.json')[0]).toBe('Gmail');
	});

	describe('with translation files of node packages', () => {
		const DEMO_TYPES: Types = {
			nodes: [
				node('n8n-nodes-demo.example', 'Example'),
				node('n8n-nodes-demo.exampleTool', 'Example Tool'),
				node('CUSTOM.example', 'Example'),
				node('n8n-nodes-base.gmail', 'Gmail'),
			],
			credentials: [
				{
					name: 'demoApi',
					displayName: 'Demo API',
					properties: [{ displayName: 'Secret', name: 'secret', type: 'string', default: '' }],
				} as ICredentialType,
				...TYPES.credentials,
			],
		};

		const PACKAGE_FILE = {
			nodes: {
				example: {
					header: { displayName: 'Ejemplo' },
					nodeView: { 'resource.displayName': 'Recurso' },
				},
			},
			credentials: { demoApi: { 'secret.displayName': 'Secreto' } },
		};

		const known = (sourcePath: string) => ({ className: 'Example', sourcePath });

		const writePackageFile = (packageDir: string, locale: string, content: unknown) => {
			const file = path.join(packageDir, 'dist/translations', `${locale}.json`);
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
			return file;
		};

		/** A package that declares the node `example` and the credential type `demoApi`. */
		const installPackage = (name = 'n8n-nodes-demo') => {
			const packageDir = path.join(rootDir, 'nodes/node_modules', name);
			mkdirSync(packageDir, { recursive: true });
			writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name }));
			const loader = new PackageDirectoryLoader(packageDir);
			loader.known = {
				nodes: { example: known('dist/nodes/Example/Example.node.js') },
				credentials: { demoApi: known('dist/credentials/DemoApi.credentials.js') },
			};
			loadNodesAndCredentials.loaders = { ...loadNodesAndCredentials.loaders, [name]: loader };
			return loader.directory;
		};

		const propertyNames = (fileName: string) =>
			readTypeFile(fileName).map(({ properties }) => properties[0].displayName);

		beforeEach(() => {
			mkdirSync(path.join(localesDir, 'es'));
		});

		it('shows the text of an installed package for its nodes and credential types', async () => {
			const packageDir = installPackage();
			writePackageFile(packageDir, 'es', PACKAGE_FILE);
			await localesService.loadFromDir(localesDir);

			await service.write(DEMO_TYPES);

			// The tool variant, the custom node with the same name and the other package stay English
			expect(displayNames('nodes.es.json')).toEqual([
				'Ejemplo',
				'Example Tool',
				'Example',
				'Gmail',
			]);
			expect(propertyNames('nodes.es.json')).toEqual([
				'Recurso',
				'Resource',
				'Resource',
				'Resource',
			]);
			expect(propertyNames('credentials.es.json')).toEqual(['Secreto', 'Client ID']);
			expect(messages('warn')).toEqual([]);
		});

		it('shows the text of a package in a custom folder with the custom prefix', async () => {
			const customDir = path.join(rootDir, 'custom');
			const packageDir = path.join(customDir, 'node_modules/n8n-nodes-demo');
			writePackageFile(packageDir, 'es', PACKAGE_FILE);
			const loader = new CustomDirectoryLoader(customDir);
			loader.known = {
				nodes: {
					example: known(path.join(loader.directory, 'node_modules/n8n-nodes-demo/dist/E.node.js')),
				},
				credentials: {},
			};
			loadNodesAndCredentials.loaders = { CUSTOM: loader };
			await localesService.loadFromDir(localesDir);

			await service.write(DEMO_TYPES);

			expect(displayNames('nodes.es.json')).toEqual([
				'Example',
				'Example Tool',
				'Ejemplo',
				'Gmail',
			]);
		});

		it('reads a package file only for a language of the locales folder', async () => {
			const packageDir = installPackage();
			// Not valid JSON, so a read of the file would log a warning
			writePackageFile(packageDir, 'fr', '{ not json');
			await localesService.loadFromDir(localesDir);

			await service.write(DEMO_TYPES);

			expect(readdirSync(typesDir).sort()).toEqual(['credentials.es.json', 'nodes.es.json']);
			expect(messages('warn')).toEqual([]);
		});

		it('accepts a file name that is not in canonical form', async () => {
			mkdirSync(path.join(localesDir, 'pt-BR'));
			const packageDir = installPackage();
			writePackageFile(packageDir, 'pt-br', {
				nodes: { example: { header: { displayName: 'Exemplo' } } },
			});
			await localesService.loadFromDir(localesDir);

			await service.write(DEMO_TYPES);

			expect(displayNames('nodes.pt-BR.json')[0]).toBe('Exemplo');
		});

		it('ignores an entry for a type that the package does not declare', async () => {
			const packageDir = installPackage();
			const file = writePackageFile(packageDir, 'es', {
				nodes: { gmail: { header: { displayName: 'Correo' } }, ...PACKAGE_FILE.nodes },
				credentials: { gmailOAuth2: { 'clientId.displayName': 'ID de cliente' } },
			});
			await localesService.loadFromDir(localesDir);

			await service.write(DEMO_TYPES);

			expect(displayNames('nodes.es.json')).toEqual([
				'Ejemplo',
				'Example Tool',
				'Example',
				'Gmail',
			]);
			expect(propertyNames('credentials.es.json')).toEqual(['Secret', 'Client ID']);
			expect(messages('warn')).toEqual([
				`Ignored entries of the translation file "${file}" of the package "n8n-nodes-demo", because the package does not declare them: nodes.gmail, credentials.gmailOAuth2.`,
			]);
		});

		it('follows the installed packages and their files on each write', async () => {
			const packageDir = installPackage();
			const file = writePackageFile(packageDir, 'es', PACKAGE_FILE);
			await localesService.loadFromDir(localesDir);
			await service.write(DEMO_TYPES);

			writeFileSync(file, '{"nodes":{"example":{"header":{"displayName":"Muestra"}}}}');
			await service.write(DEMO_TYPES);
			expect(displayNames('nodes.es.json')[0]).toBe('Muestra');

			loadNodesAndCredentials.loaders = {};
			await service.write(DEMO_TYPES);
			expect(displayNames('nodes.es.json')[0]).toBe('Example');
		});

		it('uses the file of the operator in place of the entry of the package', async () => {
			const packageDir = installPackage();
			writePackageFile(packageDir, 'es', PACKAGE_FILE);
			writeLocaleFile('es/nodes/n8n-nodes-demo.example.json', {
				header: { displayName: 'Operador' },
			});
			writeLocaleFile('es/credentials/demoApi.json', {});
			await localesService.loadFromDir(localesDir);

			await service.write(DEMO_TYPES);

			expect(displayNames('nodes.es.json')[0]).toBe('Operador');
			// The package has a translation for these two, but the operator file replaces the entry
			expect(propertyNames('nodes.es.json')[0]).toBe('Resource');
			expect(propertyNames('credentials.es.json')[0]).toBe('Secret');
		});

		it('shows English text for a package file that n8n must not use, and names the package and the file', async () => {
			const outsideFile = path.join(rootDir, 'outside.json');
			writeFileSync(outsideFile, JSON.stringify(PACKAGE_FILE));
			const broken = writePackageFile(installPackage('n8n-nodes-broken'), 'es', '{ not json');
			const shape = writePackageFile(installPackage('n8n-nodes-shape'), 'es', {
				nodes: { example: { header: 'Ejemplo' } },
			});
			const linkDir = path.join(installPackage('n8n-nodes-link'), 'dist/translations');
			mkdirSync(linkDir, { recursive: true });
			symlinkSync(outsideFile, path.join(linkDir, 'es.json'));
			await localesService.loadFromDir(localesDir);

			await service.write({
				nodes: [
					node('n8n-nodes-broken.example', 'Example'),
					node('n8n-nodes-shape.example', 'Example'),
					node('n8n-nodes-link.example', 'Example'),
				],
				credentials: [],
			});

			expect(displayNames('nodes.es.json')).toEqual(['Example', 'Example', 'Example']);
			expect(messages('warn')).toEqual([
				`Skipped the translation file "${broken}" of the package "n8n-nodes-broken", because n8n could not read it. Its text shows in English.`,
				`Skipped the translation file "${shape}" of the package "n8n-nodes-shape", because "nodes.example.header" is not an object. Its text shows in English.`,
				`Skipped the translation file "${path.join(linkDir, 'es.json')}" of the package "n8n-nodes-link", because its real path is outside its folder. Its text shows in English.`,
			]);
		});

		it('counts the keys of a package file that match no parameter', async () => {
			const packageDir = installPackage();
			writePackageFile(packageDir, 'es', {
				nodes: { example: { nodeView: { 'removed.displayName': 'Eliminado' } } },
			});
			await localesService.loadFromDir(localesDir);

			await service.write(DEMO_TYPES);

			expect(messages('info')).toEqual([
				'Applied the node translations of the locale "es". Files that match no installed node or credential type: 0. Keys that match no parameter: 1. English texts that match no parameter: 0.',
			]);
		});
	});
});
