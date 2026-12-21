import fs from 'node:fs/promises';
import path from 'node:path';

import { setupTestPackage } from '../test-utils/package-setup';
import { tmpdirTest } from '../test-utils/temp-fs';
import { loadPackageTypes } from './load-package-types';

async function writeFile(tmpdir: string, filePath: string, content: string) {
	const fullPath = path.join(tmpdir, filePath);
	await fs.mkdir(path.dirname(fullPath), { recursive: true });
	await fs.writeFile(fullPath, content);
}

const EXAMPLE_NODE = `
class Example {
	constructor() {
		this.description = {
			displayName: 'Example',
			name: 'example',
			version: 1,
			properties: [{ displayName: 'My String', name: 'myString', type: 'string', default: '' }],
		};
	}
}
exports.Example = Example;
`;

const EXAMPLE_TRIGGER_NODE = `
class ExampleTrigger {
	constructor() {
		this.description = {
			displayName: 'Example Trigger',
			name: 'exampleTrigger',
			version: 1,
			polling: true,
			properties: [{ displayName: 'Event', name: 'event', type: 'string', default: '' }],
		};
	}
	async poll() {}
}
exports.ExampleTrigger = ExampleTrigger;
`;

const VERSIONED_NODE = `
const property = (displayName) => ({ displayName, name: 'field', type: 'string', default: '' });
class VersionedV1 {
	constructor() {
		this.description = { displayName: 'Versioned', name: 'versioned', version: 1, properties: [property('Field One')] };
	}
	async execute() {}
}
class VersionedV2 {
	constructor() {
		this.description = { displayName: 'Versioned', name: 'versioned', version: [2, 2.1], properties: [property('Field Two')] };
	}
	async execute() {}
}
class Versioned {
	constructor() {
		const v2 = new VersionedV2();
		this.description = { displayName: 'Versioned', name: 'versioned', defaultVersion: 2.1 };
		this.currentVersion = 2.1;
		this.nodeVersions = { 1: new VersionedV1(), 2: v2, 2.1: v2 };
	}
}
exports.Versioned = Versioned;
`;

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

const AUTH_CREDENTIAL = `
class AuthApi {
	constructor() {
		this.name = 'authApi';
		this.displayName = 'Auth API';
		this.authenticate = { type: 'generic', properties: {} };
		this.properties = [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }];
	}
}
exports.AuthApi = AuthApi;
`;

const RESOURCES_NODE = `
const description = (version) => ({
	displayName: 'Resources',
	name: 'resources',
	version,
	defaultVersion: 2,
	credentials: [{ name: 'authApi', required: true }],
	properties: [
		{ displayName: 'Resource', name: 'resource', type: 'options', default: 'page', options: [{ name: 'Page', value: 'page' }] },
	],
});
class ResourcesV1 { constructor() { this.description = description(1); } async execute() {} }
class ResourcesV2 { constructor() { this.description = description(2); } async execute() {} }
class Resources {
	constructor() {
		this.description = { displayName: 'Resources', name: 'resources', defaultVersion: 2 };
		this.currentVersion = 2;
		this.nodeVersions = { 1: new ResourcesV1(), 2: new ResourcesV2() };
	}
}
exports.Resources = Resources;
`;

async function setupPackage(tmpdir: string) {
	await setupTestPackage(tmpdir, {
		packageJson: {
			n8n: {
				nodes: [
					'dist/nodes/Example/Example.node.js',
					'dist/nodes/Example/ExampleTrigger.node.js',
					'dist/nodes/Versioned/Versioned.node.js',
				],
				credentials: ['dist/credentials/ExampleApi.credentials.js'],
			},
		},
	});
	await writeFile(tmpdir, 'dist/nodes/Example/Example.node.js', EXAMPLE_NODE);
	await writeFile(tmpdir, 'dist/nodes/Example/ExampleTrigger.node.js', EXAMPLE_TRIGGER_NODE);
	await writeFile(tmpdir, 'dist/nodes/Versioned/Versioned.node.js', VERSIONED_NODE);
	await writeFile(tmpdir, 'dist/credentials/ExampleApi.credentials.js', EXAMPLE_CREDENTIAL);
}

describe('loadPackageTypes', () => {
	tmpdirTest('should load each node and credential type of the package', async ({ tmpdir }) => {
		await setupPackage(tmpdir);

		const { nodes, credentials } = await loadPackageTypes(tmpdir);

		expect([...nodes.keys()]).toEqual(['example', 'exampleTrigger', 'versioned']);
		expect([...credentials.keys()]).toEqual(['exampleApi']);
	});

	tmpdirTest('should add the parameters that n8n adds when it loads a node', async ({ tmpdir }) => {
		await setupPackage(tmpdir);

		const { nodes } = await loadPackageTypes(tmpdir);

		const propertyNames = (name: string) =>
			nodes.get(name)?.[0].properties.map((property) => property.name);
		expect(propertyNames('example')).toEqual(['myString', 'requestOptions']);
		expect(propertyNames('exampleTrigger')).toEqual(['pollTimes', 'event']);
	});

	tmpdirTest('should load one description for each version of a node', async ({ tmpdir }) => {
		await setupPackage(tmpdir);

		const { nodes } = await loadPackageTypes(tmpdir);

		const versions = nodes.get('versioned') ?? [];
		expect(versions.map(({ version }) => version)).toEqual([[2, 2.1], 1]);
		expect(versions.map(({ name }) => name)).toEqual(['versioned', 'versioned']);
	});

	tmpdirTest('should add the fields that n8n adds to a credential type', async ({ tmpdir }) => {
		await setupTestPackage(tmpdir, {
			packageJson: { n8n: { nodes: [], credentials: ['dist/credentials/AuthApi.credentials.js'] } },
		});
		await writeFile(tmpdir, 'dist/credentials/AuthApi.credentials.js', AUTH_CREDENTIAL);

		const { credentials } = await loadPackageTypes(tmpdir);

		expect(credentials.get('authApi')?.properties.map(({ name }) => name)).toEqual([
			'apiKey',
			'allowedHttpRequestDomains',
			'allowedDomains',
		]);
	});

	tmpdirTest(
		'should add the Custom API Call option to the newest version of a node',
		async ({ tmpdir }) => {
			await setupTestPackage(tmpdir, {
				packageJson: {
					n8n: {
						nodes: ['dist/nodes/Resources/Resources.node.js'],
						credentials: ['dist/credentials/AuthApi.credentials.js'],
					},
				},
			});
			await writeFile(tmpdir, 'dist/nodes/Resources/Resources.node.js', RESOURCES_NODE);
			await writeFile(tmpdir, 'dist/credentials/AuthApi.credentials.js', AUTH_CREDENTIAL);

			const { nodes } = await loadPackageTypes(tmpdir);

			const resourceValues = (index: number) =>
				nodes.get('resources')?.[index].properties[0].options?.map((option) => option.name);
			expect(resourceValues(0)).toEqual(['Page', 'Custom API Call']);
			expect(resourceValues(1)).toEqual(['Page']);
		},
	);

	tmpdirTest('should name the file of a class that it cannot find', async ({ tmpdir }) => {
		await setupTestPackage(tmpdir, {
			packageJson: { n8n: { nodes: ['dist/nodes/Example/Example.node.js'] } },
		});
		await writeFile(tmpdir, 'dist/nodes/Example/Example.node.js', 'exports.Other = class {};');

		await expect(loadPackageTypes(tmpdir)).rejects.toThrow(
			'dist/nodes/Example/Example.node.js has no class "Example"',
		);
	});

	tmpdirTest('should name a file that does not exist', async ({ tmpdir }) => {
		await setupTestPackage(tmpdir, {
			packageJson: { n8n: { nodes: ['dist/nodes/Missing/Missing.node.js'] } },
		});

		await expect(loadPackageTypes(tmpdir)).rejects.toThrow(
			'Cannot load dist/nodes/Missing/Missing.node.js',
		);
	});
});
