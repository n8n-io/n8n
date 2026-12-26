import { cancel, log } from '@clack/prompts';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CommandTester } from '../../test-utils/command-tester';
import { mockSpawn } from '../../test-utils/mock-child-process';
import { setupTestPackage } from '../../test-utils/package-setup';
import { tmpdirTest } from '../../test-utils/temp-fs';

async function writeFile(tmpdir: string, filePath: string, content: string) {
	const fullPath = path.join(tmpdir, filePath);
	await fs.mkdir(path.dirname(fullPath), { recursive: true });
	await fs.writeFile(fullPath, content);
}

const readJson = async (tmpdir: string, filePath: string): Promise<unknown> =>
	JSON.parse(await fs.readFile(path.join(tmpdir, filePath), 'utf-8'));

const nodeFile = (className: string, description: object) => `
class ${className} {
	constructor() {
		this.description = ${JSON.stringify(description)};
	}
	async execute() {}
}
exports.${className} = ${className};
`;

const EXAMPLE = nodeFile('Example', {
	displayName: 'Example',
	name: 'example',
	description: 'An example node',
	version: 1,
	properties: [
		{ displayName: 'My String', name: 'myString', type: 'string', default: '' },
		{ displayName: 'Count', name: 'count', type: 'number', default: 1 },
	],
});

const EXAMPLE_TRIGGER = nodeFile('ExampleTrigger', {
	displayName: 'Example Trigger',
	name: 'exampleTrigger',
	version: 1,
	properties: [],
});

const EXAMPLE_CREDENTIAL = `
class ExampleApi {
	constructor() {
		this.name = 'exampleApi';
		this.displayName = 'Example API';
		this.properties = [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }];
	}
}
exports.ExampleApi = ExampleApi;
`;

async function setupPackage(tmpdir: string) {
	await setupTestPackage(tmpdir, {
		packageJson: {
			n8n: {
				nodes: ['dist/nodes/Example/Example.node.js', 'dist/nodes/Example/ExampleTrigger.node.js'],
				credentials: ['dist/credentials/ExampleApi.credentials.js'],
			},
		},
	});
	await writeFile(tmpdir, 'dist/nodes/Example/Example.node.js', EXAMPLE);
	await writeFile(tmpdir, 'dist/nodes/Example/ExampleTrigger.node.js', EXAMPLE_TRIGGER);
	await writeFile(tmpdir, 'dist/credentials/ExampleApi.credentials.js', EXAMPLE_CREDENTIAL);
	mockSpawn('pnpm', ['exec', '--', 'tsc'], { exitCode: 0 });
}

const warnings = () => vi.mocked(log.warning).mock.calls.map(([message]) => message);

describe('translations extract command', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	tmpdirTest(
		'should write the English file of each node and credential type',
		async ({ tmpdir }) => {
			await setupPackage(tmpdir);

			await CommandTester.run('translations:extract');

			expect(await readJson(tmpdir, 'translations/en/nodes/example.json')).toEqual({
				header: { description: 'An example node', displayName: 'Example' },
				nodeView: { 'count.displayName': 'Count', 'myString.displayName': 'My String' },
			});
			expect(await readJson(tmpdir, 'translations/en/nodes/exampleTrigger.json')).toEqual({
				header: { displayName: 'Example Trigger' },
				nodeView: {},
			});
			expect(await readJson(tmpdir, 'translations/en/credentials/exampleApi.json')).toEqual({
				'apiKey.displayName': 'API Key',
			});
		},
	);

	tmpdirTest('should write the files with tabs and a final newline', async ({ tmpdir }) => {
		await setupPackage(tmpdir);

		await CommandTester.run('translations:extract');

		const text = await fs.readFile(
			path.join(tmpdir, 'translations/en/credentials/exampleApi.json'),
			'utf-8',
		);
		expect(text).toBe('{\n\t"apiKey.displayName": "API Key"\n}\n');
	});

	tmpdirTest('should delete an English file that matches no type', async ({ tmpdir }) => {
		await setupPackage(tmpdir);
		await writeFile(tmpdir, 'translations/en/nodes/removed.json', '{}');

		await CommandTester.run('translations:extract');

		expect(tmpdir).toNotHaveFile('translations/en/nodes/removed.json');
	});

	tmpdirTest('should not change the files of other languages', async ({ tmpdir }) => {
		await setupPackage(tmpdir);
		const spanish = '{ "header": { "displayName": "Ejemplo" } }';
		await writeFile(tmpdir, 'translations/es/nodes/example.json', spanish);
		await writeFile(tmpdir, 'translations/es/nodes/removed.json', '{}');

		await CommandTester.run('translations:extract');

		await expect(tmpdir).toHaveFileEqual('translations/es/nodes/example.json', spanish);
		await expect(tmpdir).toHaveFileEqual('translations/es/nodes/removed.json', '{}');
	});

	tmpdirTest(
		'should print the keys that a file of another language does not have',
		async ({ tmpdir }) => {
			await setupPackage(tmpdir);
			await writeFile(
				tmpdir,
				'translations/es/nodes/example.json',
				'{ "header": { "displayName": "Ejemplo", "description": "Un nodo" }, "nodeView": { "count.displayName": "Cantidad" } }',
			);

			await CommandTester.run('translations:extract');

			expect(warnings()).toContainEqual(
				expect.stringContaining(
					'translations/es/nodes/example.json does not have these keys: nodeView.myString.displayName',
				),
			);
		},
	);

	tmpdirTest(
		'should print each file of another language that matches no type',
		async ({ tmpdir }) => {
			await setupPackage(tmpdir);
			await writeFile(tmpdir, 'translations/es/nodes/removed.json', '{}');

			await CommandTester.run('translations:extract');

			expect(warnings()).toContainEqual(
				expect.stringContaining('translations/es/nodes/removed.json matches no node'),
			);
		},
	);

	tmpdirTest(
		'should print a credential type that the package does not declare',
		async ({ tmpdir }) => {
			await setupPackage(tmpdir);
			await writeFile(
				tmpdir,
				'dist/nodes/Example/Example.node.js',
				nodeFile('Example', {
					displayName: 'Example',
					name: 'example',
					version: 1,
					credentials: [{ name: 'httpHeaderAuth' }],
					properties: [],
				}),
			);

			await CommandTester.run('translations:extract');

			expect(warnings()).toContainEqual(
				expect.stringContaining('The node "example" uses the credential type "httpHeaderAuth"'),
			);
		},
	);

	tmpdirTest('should stop for a node name that is not a file name', async ({ tmpdir }) => {
		await setupPackage(tmpdir);
		await writeFile(
			tmpdir,
			'dist/nodes/Example/Example.node.js',
			nodeFile('Example', {
				displayName: 'Example',
				name: '../example',
				version: 1,
				properties: [],
			}),
		);

		await expect(CommandTester.run('translations:extract')).rejects.toThrow('EEXIT: 1');

		expect(cancel).toHaveBeenCalledWith(expect.stringContaining('"../example"'));
		expect(tmpdir).toNotHaveFile('translations');
	});

	tmpdirTest('should stop when the TypeScript build fails', async ({ tmpdir }) => {
		await setupPackage(tmpdir);
		mockSpawn('pnpm', ['exec', '--', 'tsc'], { exitCode: 1, stderr: 'error TS2304' });

		await expect(CommandTester.run('translations:extract')).rejects.toThrow('EEXIT: 1');

		expect(cancel).toHaveBeenCalledWith('TypeScript build failed');
	});
});
