import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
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
import { PackageTranslationsService } from '../package-translations.service';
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
	let service: TranslatedTypeFilesService;
	let recognizesNode: (type: string) => boolean;
	let knownNodes: Record<string, { className: string; sourcePath: string }>;
	let knownCredentials: Record<string, { className: string; sourcePath: string }>;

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

		// A tool variant is not a node of a package
		recognizesNode = (type) => type !== 'n8n-nodes-base.gmailTool';

		logger = mock<Logger>();
		const instanceSettings = mock<InstanceSettings>({ staticCacheDir });
		knownNodes = {};
		knownCredentials = {};
		const loadNodesAndCredentials = {
			recognizesNode: (type: string) => recognizesNode(type),
			get knownNodes() {
				return knownNodes;
			},
			get knownCredentials() {
				return knownCredentials;
			},
			loaderDirectories: [path.join(rootDir, 'nodes/node_modules/n8n-nodes-demo')],
		} as unknown as LoadNodesAndCredentials;
		const nodeTranslationsService = new NodeTranslationsService(
			logger,
			new PackageTranslationsService(logger, loadNodesAndCredentials),
		);
		localesService = new LocalesService(
			logger,
			mock<GlobalConfig>({ localization: { defaultLocale: 'en', localesDir } }),
			instanceSettings,
			nodeTranslationsService,
		);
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
			{
				displayName: 'Recurso',
				englishDisplayName: 'Resource',
				name: 'resource',
				type: 'string',
				default: '',
			},
		]);
		expect(readTypeFile('credentials.es.json')[0].properties[0].displayName).toBe('ID de cliente');
		// A language without node files gets a copy with the English text
		expect(readTypeFile('nodes.de.json')).toEqual(TYPES.nodes);
		expect(readTypeFile('credentials.de.json')).toEqual(TYPES.credentials);
		expect(messages('info')).toEqual([
			'Applied the node translations of the locale "de". Files that match no installed node or credential type: 0. Keys that match no parameter: 0. Keys in files of node packages that match no parameter: 0.',
			'Applied the node translations of the locale "es". Files that match no installed node or credential type: 2 (nodes/n8n-nodes-base.gmailTool.json, nodes/n8n-nodes-base.notInstalled.json). Keys that match no parameter: 1. Keys in files of node packages that match no parameter: 0.',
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
			`Skipped the translation file "${path.join(nodesDir, 'n8n-nodes-base.slack.json')}", because it is outside the folder of the translation files. Its text shows in English.`,
		]);
	});

	it('removes the copies of a language whose write fails, and writes the other languages', async () => {
		writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', { header: { displayName: 'Correo' } });
		mkdirSync(path.join(localesDir, 'de'));
		await localesService.loadFromDir(localesDir);
		// The languages are written in the order "de", "es". The first node of "es" fails.
		let calls = 0;
		recognizesNode = () => {
			if (++calls === TYPES.nodes.length + 1) throw new Error('no translation');
			return true;
		};

		await service.write(TYPES);

		expect(readdirSync(typesDir).sort()).toEqual(['credentials.de.json', 'nodes.de.json']);
		expect(messages('warn')).toEqual([
			'Could not write the translated node descriptions of the locale "es". Its node and credential text shows in English.',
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

	it('reads the files of a language again at each write', async () => {
		writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', { header: { displayName: 'Correo' } });
		await localesService.loadFromDir(localesDir);
		await service.write(TYPES);
		rmSync(path.join(localesDir, 'es/nodes'), { recursive: true });

		await service.write(TYPES);

		expect(displayNames('nodes.es.json')[0]).toBe('Gmail');
	});

	describe('with translation files in a node package', () => {
		const EXAMPLE = 'n8n-nodes-demo.example';
		const types: Types = {
			nodes: [node(EXAMPLE, 'Example')],
			credentials: [
				{
					name: 'demoApi',
					displayName: 'Demo API',
					properties: [
						{ displayName: 'Secret', name: 'secret', type: 'string', default: '' },
						{ displayName: 'Region', name: 'region', type: 'string', default: '' },
					],
				} as ICredentialType,
			],
		};
		let distDir: string;

		const writePackageFile = (relativePath: string, content: unknown) => {
			const file = path.join(distDir, 'translations', relativePath);
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(file, JSON.stringify(content));
		};

		beforeEach(() => {
			distDir = path.join(rootDir, 'nodes/node_modules/n8n-nodes-demo/dist');
			knownNodes[EXAMPLE] = {
				className: 'Example',
				sourcePath: path.join(distDir, 'nodes/Example/Example.node.js'),
			};
			knownCredentials.demoApi = {
				className: 'DemoApi',
				sourcePath: path.join(distDir, 'credentials/DemoApi.credentials.js'),
			};
		});

		it('shows the text of the package only where the operator gives no translation', async () => {
			writePackageFile('es/nodes/example.json', {
				header: { displayName: 'Ejemplo del paquete', description: 'Texto del paquete' },
				nodeView: { 'resource.displayName': 'Recurso del paquete', 'gone.displayName': 'x' },
			});
			writePackageFile('es/credentials/demoApi.json', {
				'secret.displayName': 'Secreto del paquete',
				'region.displayName': 'Región del paquete',
			});
			writeLocaleFile(`es/nodes/${EXAMPLE}.json`, {
				header: { displayName: 'Ejemplo del operador' },
			});
			writeLocaleFile('es/credentials/demoApi.json', {
				'secret.displayName': 'Secreto del operador',
			});
			await localesService.loadFromDir(localesDir);

			await service.write(types);

			expect(readTypeFile('nodes.es.json')).toEqual([
				{
					displayName: 'Ejemplo del operador',
					name: EXAMPLE,
					description: 'Texto del paquete',
					version: 1,
					properties: [
						{
							displayName: 'Recurso del paquete',
							englishDisplayName: 'Resource',
							name: 'resource',
							type: 'string',
							default: '',
						},
					],
				},
			]);
			expect(
				readTypeFile('credentials.es.json')[0].properties.map(({ displayName }) => displayName),
			).toEqual(['Secreto del operador', 'Región del paquete']);
			expect(messages('info')).toEqual([
				'Applied the node translations of the locale "es". Files that match no installed node or credential type: 0. Keys that match no parameter: 0. Keys in files of node packages that match no parameter: 1.',
			]);
		});

		it('follows a change of the package files at the next write, with no restart', async () => {
			mkdirSync(path.join(localesDir, 'es'));
			await localesService.loadFromDir(localesDir);
			await service.write(types);
			expect(displayNames('nodes.es.json')).toEqual(['Example']);

			// The install of a package, or its update
			writePackageFile('es/nodes/example.json', { header: { displayName: 'Ejemplo' } });
			await service.write(types);
			expect(displayNames('nodes.es.json')).toEqual(['Ejemplo']);

			// The removal of the package
			delete knownNodes[EXAMPLE];
			await service.write(types);
			expect(displayNames('nodes.es.json')).toEqual(['Example']);
		});
	});

	describe('findFileToServe', () => {
		beforeEach(async () => {
			mkdirSync(path.join(localesDir, 'es'));
			await localesService.loadFromDir(localesDir);
		});

		it('returns the copy of a language', async () => {
			await service.write(TYPES);

			expect(await service.findFileToServe('nodes', 'es')).toBe('types/nodes.es.json');
			expect(await service.findFileToServe('credentials', 'es')).toBe('types/credentials.es.json');
		});

		it('returns the English file for a language that has no copy', async () => {
			expect(await service.findFileToServe('nodes', 'es')).toBe('types/nodes.json');
		});

		it.each(['en', 'fr', 'ES', '../es'])('returns no file for the code "%s"', async (code) => {
			writeFileSync(path.join(typesDir, 'nodes.fr.json'), '[]');

			expect(await service.findFileToServe('nodes', code)).toBeUndefined();
		});
	});
});
