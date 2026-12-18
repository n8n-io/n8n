import type { Logger } from '@n8n/backend-common';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INodeTypeDescription } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { NodeTranslationsService } from '../node-translations.service';
import { PackageTranslationsService } from '../package-translations.service';

/** A description as a node class holds it: `name` has no package prefix. */
const node = (name: string, displayName: string) =>
	mock<INodeTypeDescription>({ displayName, name, description: '', properties: [] });

const GMAIL = 'n8n-nodes-base.gmail';

describe('NodeTranslationsService', () => {
	let localesDir: string;
	let logger: ReturnType<typeof mock<Logger>>;
	let service: NodeTranslationsService;
	let rootDir: string;
	let knownNodes: Record<string, { className: string; sourcePath: string }>;
	let knownCredentials: Record<string, { className: string; sourcePath: string }>;
	/** The folders that n8n loads nodes from: the package folders and the custom folders. */
	let loaderDirectories: string[];

	const writeLocaleFile = (relativePath: string, content: string) => {
		const file = path.join(localesDir, relativePath);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, content);
	};

	beforeEach(() => {
		rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'n8n-node-translations-test-')));
		localesDir = path.join(rootDir, 'locales');
		mkdirSync(localesDir);
		logger = mock<Logger>();
		knownNodes = {};
		knownCredentials = {};
		loaderDirectories = [
			path.join(rootDir, 'custom'),
			path.join(rootDir, 'nodes/node_modules/n8n-nodes-demo'),
		];
		const loadNodesAndCredentials = {
			get knownNodes() {
				return knownNodes;
			},
			get knownCredentials() {
				return knownCredentials;
			},
			get loaderDirectories() {
				return loaderDirectories;
			},
		} as unknown as LoadNodesAndCredentials;
		service = new NodeTranslationsService(
			logger,
			new PackageTranslationsService(logger, loadNodesAndCredentials),
		);
		service.addLocale('es', path.join(localesDir, 'es'), localesDir);
	});

	afterEach(() => {
		rmSync(rootDir, { recursive: true, force: true });
	});

	describe('translateNode', () => {
		it('translates a description with the file of its node type', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Correo"}}');
			writeLocaleFile(
				'es/nodes/@n8n/n8n-nodes-langchain.agent.json',
				'{"header":{"displayName":"Agente de IA"}}',
			);

			const gmail = await service.translateNode('es', GMAIL, node('gmail', 'Gmail'));
			const agent = await service.translateNode(
				'es',
				'@n8n/n8n-nodes-langchain.agent',
				node('agent', 'AI Agent'),
			);

			expect(gmail.displayName).toBe('Correo');
			// The name of the description does not change
			expect(gmail.name).toBe('gmail');
			expect(agent.displayName).toBe('Agente de IA');
		});

		it('keeps the English text for a node type without a file', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Correo"}}');
			const slack = node('slack', 'Slack');

			expect(await service.translateNode('es', 'n8n-nodes-base.slack', slack)).toBe(slack);
		});

		it('keeps the English text for a file that is not valid JSON, with no warning', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{ not json');
			const gmail = node('gmail', 'Gmail');

			expect(await service.translateNode('es', GMAIL, gmail)).toBe(gmail);
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('uses only a file in the nodes folder of the language', async () => {
			writeLocaleFile('de/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Post"}}');
			const gmail = node('gmail', 'Gmail');

			expect(await service.translateNode('es', `../../de/nodes/${GMAIL}`, gmail)).toBe(gmail);
		});

		it('keeps the English text for a language that the locales folder does not supply', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Correo"}}');
			const gmail = node('gmail', 'Gmail');

			expect(await service.translateNode('fr', GMAIL, gmail)).toBe(gmail);
			service.clear();
			expect(await service.translateNode('es', GMAIL, gmail)).toBe(gmail);
		});
	});

	describe('files of a node package', () => {
		/** Adds a node file to the known nodes, and returns the folder of its package. */
		const addNode = (type: string, packageDir: string, nodeFile: string) => {
			knownNodes[type] = { className: 'Node', sourcePath: path.join(packageDir, nodeFile) };
			return packageDir;
		};

		const writeFile = (file: string, content: unknown) => {
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
		};

		const header = (displayName: string) => ({ header: { displayName } });

		it('translates a node of a community package, and the file of the operator has priority', async () => {
			const type = 'n8n-nodes-demo.example';
			const packageDir = addNode(
				type,
				path.join(rootDir, 'nodes/node_modules/n8n-nodes-demo'),
				'dist/nodes/Example/Example.node.js',
			);
			writeFile(path.join(packageDir, 'dist/translations/es/nodes/example.json'), {
				header: { displayName: 'Ejemplo del paquete', description: 'Texto del paquete' },
			});
			const example = node('example', 'Example');

			const withPackageFile = await service.translateNode('es', type, example);
			writeLocaleFile(`es/nodes/${type}.json`, JSON.stringify(header('Ejemplo del operador')));
			const withOperatorFile = await service.translateNode('es', type, example);

			expect(withPackageFile.displayName).toBe('Ejemplo del paquete');
			expect(withOperatorFile.displayName).toBe('Ejemplo del operador');
			expect(withOperatorFile.description).toBe('Texto del paquete');
		});

		it('uses for each node of a custom folder only the files of its own package', async () => {
			const customDir = path.join(rootDir, 'custom');
			const first = path.join(customDir, 'node_modules/n8n-nodes-first');
			const second = path.join(customDir, 'node_modules/n8n-nodes-second');
			// A node and its trigger node have their source files in one folder
			addNode('CUSTOM.example', first, 'dist/nodes/Example/Example.node.js');
			addNode('CUSTOM.exampleTrigger', first, 'dist/nodes/Example/ExampleTrigger.node.js');
			addNode('CUSTOM.other', second, 'dist/nodes/Other/Other.node.js');
			writeFile(path.join(first, 'dist/translations/es/nodes/example.json'), header('Ejemplo'));
			writeFile(
				path.join(first, 'dist/translations/es/nodes/exampleTrigger.json'),
				header('Disparador'),
			);
			// A package cannot change the text of a node of a different package
			writeFile(path.join(first, 'dist/translations/es/nodes/other.json'), header('Ajeno'));
			writeFile(path.join(second, 'dist/translations/es/nodes/example.json'), header('Ajeno'));

			const translate = async (type: string, name: string) =>
				(await service.translateNode('es', type, node(name, 'English'))).displayName;

			expect(await translate('CUSTOM.example', 'example')).toBe('Ejemplo');
			expect(await translate('CUSTOM.exampleTrigger', 'exampleTrigger')).toBe('Disparador');
			expect(await translate('CUSTOM.other', 'other')).toBe('English');
		});

		it('translates a node of a package that is a symlink in the custom folder', async () => {
			const realPackageDir = path.join(rootDir, 'dev/n8n-nodes-demo');
			writeFile(
				path.join(realPackageDir, 'dist/translations/es/nodes/example.json'),
				header('Ejemplo'),
			);
			const nodeModulesDir = path.join(rootDir, 'custom/node_modules');
			mkdirSync(nodeModulesDir, { recursive: true });
			symlinkSync(realPackageDir, path.join(nodeModulesDir, 'n8n-nodes-demo'));
			addNode(
				'CUSTOM.example',
				path.join(nodeModulesDir, 'n8n-nodes-demo'),
				'dist/nodes/Example/Example.node.js',
			);

			const translated = await service.translateNode('es', 'CUSTOM.example', node('example', 'E'));

			expect(translated.displayName).toBe('Ejemplo');
		});

		it('reads no package file for a language that the locales folder does not supply', async () => {
			const packageDir = addNode(
				'CUSTOM.example',
				path.join(rootDir, 'custom/node_modules/n8n-nodes-demo'),
				'dist/nodes/Example/Example.node.js',
			);
			writeFile(
				path.join(packageDir, 'dist/translations/fr/nodes/example.json'),
				header('Exemple'),
			);
			const example = node('example', 'Example');

			expect(await service.translateNode('fr', 'CUSTOM.example', example)).toBe(example);
			expect(await service.loadTranslator('fr')).toBeUndefined();
		});

		it('reads no package file for a node file that is not below a dist folder', async () => {
			// An operator copied the content of a dist folder directly into the custom folder
			const customDir = addNode(
				'CUSTOM.example',
				path.join(rootDir, 'custom'),
				'nodes/Example/Example.node.js',
			);
			writeFile(path.join(customDir, 'translations/es/nodes/example.json'), header('Ejemplo'));
			const example = node('example', 'Example');

			expect(await service.translateNode('es', 'CUSTOM.example', example)).toBe(example);
		});

		it('reads no package file from a dist folder above the folder that n8n loads nodes from', async () => {
			// The path of the custom folder has a dist folder, and the node file is not in a package
			const customDir = path.join(rootDir, 'dist/custom');
			loaderDirectories = [customDir];
			addNode('CUSTOM.example', customDir, 'Example.node.js');
			writeFile(path.join(rootDir, 'dist/translations/es/nodes/example.json'), header('Ejemplo'));
			const example = node('example', 'Example');

			expect(await service.translateNode('es', 'CUSTOM.example', example)).toBe(example);
		});

		it('does not use a package file that links to a file outside the package', async () => {
			const packageDir = addNode(
				'CUSTOM.example',
				path.join(rootDir, 'custom/node_modules/n8n-nodes-demo'),
				'dist/nodes/Example/Example.node.js',
			);
			const outsideFile = path.join(rootDir, 'outside.json');
			writeFile(outsideFile, header('Fuera'));
			const nodesDir = path.join(packageDir, 'dist/translations/es/nodes');
			mkdirSync(nodesDir, { recursive: true });
			symlinkSync(outsideFile, path.join(nodesDir, 'example.json'));
			const example = node('example', 'Example');

			expect(await service.translateNode('es', 'CUSTOM.example', example)).toBe(example);
		});

		it('loads the node and credential files of all packages, and names a bad file in the log', async () => {
			const packageDir = path.join(rootDir, 'nodes/node_modules/n8n-nodes-demo');
			addNode('n8n-nodes-demo.example', packageDir, 'dist/nodes/Example/Example.node.js');
			addNode('n8n-nodes-demo.broken', packageDir, 'dist/nodes/Broken/Broken.node.js');
			addNode('n8n-nodes-demo.invalid', packageDir, 'dist/nodes/Invalid/Invalid.node.js');
			knownCredentials.demoApi = {
				className: 'DemoApi',
				sourcePath: path.join(packageDir, 'dist/credentials/DemoApi.credentials.js'),
			};
			const translationsDir = path.join(packageDir, 'dist/translations/es');
			writeFile(path.join(translationsDir, 'nodes/example.json'), header('Ejemplo'));
			writeFile(path.join(translationsDir, 'nodes/broken.json'), '["an array"]');
			writeFile(path.join(translationsDir, 'nodes/invalid.json'), '{"header":');
			writeFile(path.join(translationsDir, 'credentials/demoApi.json'), {
				'secret.displayName': 'Secreto',
			});

			const translator = (await service.loadTranslator('es'))!;

			// The descriptions of the type files have the full node type as their name
			expect(translator.translateNode(node('n8n-nodes-demo.example', 'Example')).displayName).toBe(
				'Ejemplo',
			);
			expect(translator.translateNode(node('n8n-nodes-demo.broken', 'Broken')).displayName).toBe(
				'Broken',
			);
			const credential = translator.translateCredential({
				name: 'demoApi',
				displayName: 'Demo API',
				properties: [{ displayName: 'Secret', name: 'secret', type: 'string', default: '' }],
			});
			expect(credential.properties[0].displayName).toBe('Secreto');
			expect(logger.warn.mock.calls).toEqual([
				[
					`Skipped the translation file "${path.join(translationsDir, 'nodes/broken.json')}" of a node package, because it is not a JSON object. n8n does not use its text.`,
					undefined,
				],
				[
					`Skipped the translation file "${path.join(translationsDir, 'nodes/invalid.json')}" of a node package, because n8n could not read it. n8n does not use its text.`,
					{ error: expect.any(SyntaxError) },
				],
			]);
		});
	});
});
