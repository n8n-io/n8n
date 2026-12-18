import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { USAGE } from './extract-node-translations.lib.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('./extract-node-translations.mjs', import.meta.url));

const CONFLICT_MESSAGE_START = 'Keys with texts that the files cannot keep apart: ';
const CONFLICT_MESSAGE_END =
	'These keys have no entry, so each text stays in English. To translate them, add the key to the file by hand.';

const temporaryDirectories = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function createDirectory() {
	const directory = mkdtempSync(join(tmpdir(), 'extract-node-translations-'));
	temporaryDirectories.push(directory);
	return directory;
}

function writeJson(filePath, value) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, JSON.stringify(value));
}

function readJson(filePath) {
	return JSON.parse(readFileSync(filePath, 'utf8'));
}

function runScript(args, scriptPath = SCRIPT_PATH) {
	const { status, stdout, stderr } = spawnSync(process.execPath, [scriptPath, ...args], {
		encoding: 'utf8',
	});
	return { status, stdout, stderr };
}

/**
 * Writes the input files, runs the command and reads what the command wrote. Pass `credentials` to
 * run the command with `--includeCredentials`.
 */
function runCommand({ nodes = [], credentials, requestedNodes = [] } = {}) {
	const directory = createDirectory();
	const nodesPath = join(directory, 'nodes.json');
	const credentialsPath = join(directory, 'credentials.json');
	const outputDir = join(directory, 'output');
	writeJson(nodesPath, nodes);

	const credentialArgs = [];
	if (credentials) {
		writeJson(credentialsPath, credentials);
		credentialArgs.push('--includeCredentials', '--credentials', credentialsPath);
	}

	const requestedArgs = requestedNodes.flatMap((type) => ['--node', type]);
	const result = runScript([
		'--nodes',
		nodesPath,
		...credentialArgs,
		...requestedArgs,
		'--output',
		outputDir,
	]);

	const files = existsSync(outputDir)
		? readdirSync(outputDir, { recursive: true })
				.filter((path) => statSync(join(outputDir, path)).isFile())
				.map((path) => path.split(sep).join('/'))
				.sort()
		: [];

	const typesIn = (folder) =>
		files
			.filter((file) => file.startsWith(`${folder}/`))
			.map((file) => file.slice(folder.length + 1, -'.json'.length));

	return {
		...result,
		directory,
		credentialsPath,
		outputDir,
		files,
		nodeTypes: typesIn('nodes'),
		credentialTypes: typesIn('credentials'),
		nodeFile: (type = 'n8n-nodes-base.gmail') => readJson(join(outputDir, 'nodes', `${type}.json`)),
		credentialFile: (type) => readJson(join(outputDir, 'credentials', `${type}.json`)),
	};
}

/** Runs the command and checks that it succeeds. */
function extractFiles(options) {
	const result = runCommand(options);
	assert.equal(result.status, 0, result.stderr);
	return result;
}

function nodeVersion({
	name = 'n8n-nodes-base.gmail',
	displayName = 'Gmail',
	defaultName = displayName,
	version = 1,
	properties = [],
	credentials = [],
	usableAsTool,
} = {}) {
	return {
		name,
		displayName,
		description: `${displayName} node`,
		defaults: { name: defaultName },
		version,
		properties,
		credentials,
		...(usableAsTool && { usableAsTool: true }),
	};
}

function parameter(name, displayName, overrides = {}) {
	return { displayName, name, type: 'string', default: '', ...overrides };
}

function credentialType(name, { properties = [], extendsNames } = {}) {
	return {
		name,
		displayName: name,
		properties,
		...(extendsNames && { extends: extendsNames }),
	};
}

const setVersions = [
	nodeVersion({ name: 'n8n-nodes-base.set', displayName: 'Set', version: 2 }),
	nodeVersion({
		name: 'n8n-nodes-base.set',
		displayName: 'Edit Fields (Set)',
		defaultName: 'Edit Fields',
		version: 3,
	}),
];

describe('node file', () => {
	it('writes the text fields of a parameter under the parameter name', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({
					properties: [
						parameter('query', 'Query', {
							description: 'Search text',
							placeholder: 'Type here',
							hint: 'Use quotes',
							typeOptions: {
								multipleValueButtonText: 'Add value',
								addOptionalFieldButtonText: 'Add field',
							},
						}),
					],
				}),
			],
		});

		assert.deepEqual(result.nodeFile().nodeView, {
			'query.displayName': 'Query',
			'query.description': 'Search text',
			'query.placeholder': 'Type here',
			'query.hint': 'Use quotes',
			'query.multipleValueButtonText': 'Add value',
			'query.addOptionalFieldButtonText': 'Add field',
		});
	});

	it('writes the name, description and action of a dropdown entry under its value', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({
					properties: [
						{
							displayName: 'Operation',
							name: 'operation',
							type: 'options',
							default: 'get',
							options: [
								{
									name: 'Get',
									value: 'get',
									description: 'Get a message',
									action: 'Get a message',
								},
								{ name: 'Count', value: 2, action: 'Count messages' },
							],
						},
					],
				}),
			],
		});

		assert.deepEqual(result.nodeFile().nodeView, {
			'operation.displayName': 'Operation',
			'operation.options.get.displayName': 'Get',
			'operation.options.get.description': 'Get a message',
			'operation.options.get.action': 'Get a message',
			'operation.options.2.displayName': 'Count',
			'operation.options.2.action': 'Count messages',
		});
	});

	it('writes the fields of a collection and the groups of a fixed collection', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({
					properties: [
						{
							displayName: 'Additional Fields',
							name: 'additionalFields',
							type: 'collection',
							default: {},
							options: [
								parameter('label', 'Label'),
								{
									displayName: 'Mode',
									name: 'mode',
									type: 'options',
									default: 'fast',
									options: [{ name: 'Fast', value: 'fast' }],
								},
							],
						},
						{
							displayName: 'Filters',
							name: 'filters',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									displayName: 'Rule',
									name: 'rule',
									values: [parameter('field', 'Field')],
								},
							],
						},
					],
				}),
			],
		});

		assert.deepEqual(result.nodeFile().nodeView, {
			'additionalFields.displayName': 'Additional Fields',
			'additionalFields.options.label.displayName': 'Label',
			'additionalFields.options.mode.displayName': 'Mode',
			'additionalFields.options.mode.options.fast.displayName': 'Fast',
			'filters.displayName': 'Filters',
			'filters.options.rule.displayName': 'Rule',
			'filters.options.rule.values.field.displayName': 'Field',
		});
	});

	it('writes no key and lists its texts when the texts of a key differ between versions', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({
					version: 1,
					properties: [parameter('messageId', 'Message ID'), parameter('threadId', 'Thread')],
				}),
				nodeVersion({
					version: 2,
					properties: [parameter('messageId', 'Draft ID'), parameter('threadId', 'Thread')],
				}),
			],
		});

		const { nodeView } = result.nodeFile();
		assert.equal('messageId.displayName' in nodeView, false);
		assert.equal(nodeView['threadId.displayName'], 'Thread');
		assert.equal(
			result.stderr,
			[
				`${CONFLICT_MESSAGE_START}1. ${CONFLICT_MESSAGE_END}`,
				'  nodes/n8n-nodes-base.gmail.json: messageId.displayName: "Draft ID" | "Message ID"',
				`Node files: 1. Credential files: 0. Keys: 3. Output folder: ${result.outputDir}.`,
				'',
			].join('\n'),
		);
	});

	it('keeps the parameters of every version', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({ version: 1, properties: [parameter('oldOnly', 'Old')] }),
				nodeVersion({ version: 2, properties: [parameter('newOnly', 'New')] }),
			],
		});

		assert.deepEqual(result.nodeFile().nodeView, {
			'oldOnly.displayName': 'Old',
			'newOnly.displayName': 'New',
		});
	});

	it('writes no display name and lists its texts when the display names differ', () => {
		const result = extractFiles({ nodes: setVersions });

		assert.equal('displayName' in result.nodeFile('n8n-nodes-base.set').header, false);
		assert.ok(
			result.stderr.includes(
				'nodes/n8n-nodes-base.set.json: header.displayName: "Edit Fields (Set)" | "Set"',
			),
			result.stderr,
		);
	});

	it('leaves out a key whose only text is empty', () => {
		const result = extractFiles({
			nodes: [nodeVersion({ properties: [parameter('query', 'Query', { description: '' })] })],
		});

		assert.equal('query.description' in result.nodeFile().nodeView, false);
	});

	it('writes no key when another version has an empty text for the same key', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({
					version: 1,
					properties: [parameter('query', 'Query', { description: '' })],
				}),
				nodeVersion({
					version: 2,
					properties: [parameter('query', 'Query', { description: 'Search text' })],
				}),
			],
		});

		assert.equal('query.description' in result.nodeFile().nodeView, false);
		assert.ok(result.stderr.includes('query.description: "Search text"'), result.stderr);
	});

	it('writes no defaultName and lists its texts when the default names differ between versions', () => {
		const result = extractFiles({ nodes: setVersions });

		assert.equal('defaultName' in result.nodeFile('n8n-nodes-base.set').header, false);
		assert.ok(result.stderr.includes('header.defaultName:'), result.stderr);
	});

	it('writes no defaultName when every default name equals its display name', () => {
		const result = extractFiles({ nodes: [nodeVersion()] });

		assert.equal('defaultName' in result.nodeFile().header, false);
	});

	it('sorts the keys of each section', () => {
		const result = extractFiles({
			nodes: [nodeVersion({ properties: [parameter('zeta', 'Z'), parameter('alpha', 'A')] })],
		});

		const file = result.nodeFile();
		assert.deepEqual(Object.keys(file), ['header', 'nodeView']);
		assert.deepEqual(Object.keys(file.nodeView), Object.keys(file.nodeView).sort());
	});

	it('writes the same file when the order of the versions in the input changes', () => {
		const versions = [
			nodeVersion({ version: 1, properties: [parameter('query', 'First')] }),
			nodeVersion({ version: 2, properties: [parameter('query', 'Second')] }),
			nodeVersion({ version: 2, properties: [parameter('query', 'Alpha')] }),
		];

		const result = extractFiles({ nodes: versions });
		const reversed = extractFiles({ nodes: [...versions].reverse() });

		assert.deepEqual(reversed.nodeFile(), result.nodeFile());
		assert.ok(reversed.stderr.includes('query.displayName: "Alpha" | "First" | "Second"'));
		assert.ok(
			result.stderr.includes('query.displayName: "Alpha" | "First" | "Second"'),
			result.stderr,
		);
	});

	describe('parameters with the same name', () => {
		const show = (displayOptions) => ({ displayOptions: { show: displayOptions } });

		it('writes the common text without a context and the other text with the resource', () => {
			const result = extractFiles({
				nodes: [
					nodeVersion({
						properties: [
							parameter(
								'messageId',
								'Message ID',
								show({ resource: ['message'], operation: ['get'] }),
							),
							parameter(
								'messageId',
								'Message ID',
								show({ resource: ['message'], operation: ['delete'] }),
							),
							parameter('messageId', 'Draft ID', show({ resource: ['draft'], operation: ['get'] })),
						],
					}),
				],
			});

			assert.deepEqual(result.nodeFile().nodeView, {
				'messageId.displayName': 'Message ID',
				'messageId.resource.draft.displayName': 'Draft ID',
			});
			assert.equal(result.stderr.includes(CONFLICT_MESSAGE_START), false);
		});

		it('writes a key with the resource for the texts of the options of a dropdown', () => {
			const operation = (resource, action) => ({
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				default: 'create',
				options: [{ name: 'Create', value: 'create', action }],
				...show({ resource: [resource] }),
			});

			const result = extractFiles({
				nodes: [
					nodeVersion({
						properties: [
							operation('draft', 'Create a draft'),
							operation('label', 'Create a label'),
							operation('message', 'Create a message'),
						],
					}),
				],
			});

			const { nodeView } = result.nodeFile();
			assert.equal(nodeView['operation.options.create.action'], 'Create a draft');
			assert.equal(nodeView['operation.resource.label.options.create.action'], 'Create a label');
			assert.equal(
				nodeView['operation.resource.message.options.create.action'],
				'Create a message',
			);
			assert.equal(result.stderr.includes(CONFLICT_MESSAGE_START), false);
		});

		it('writes a key with the operation for a parameter that another operation also uses', () => {
			const update = parameter(
				'columnToMatchOn',
				'Column to Match On',
				show({ operation: ['update'] }),
			);
			const upsert = parameter('columnToMatchOn', 'Unique Column', show({ operation: ['upsert'] }));

			const result = extractFiles({ nodes: [nodeVersion({ properties: [update, upsert] })] });

			assert.deepEqual(result.nodeFile().nodeView, {
				'columnToMatchOn.displayName': 'Column to Match On',
				'columnToMatchOn.operation.upsert.displayName': 'Unique Column',
			});
		});

		it('writes a key with the resource and the operation when no broader key fits', () => {
			const messageGet = parameter(
				'messageId',
				'Message ID',
				show({ resource: ['message'], operation: ['get'] }),
			);
			const messageSend = parameter(
				'messageId',
				'Message ID',
				show({ resource: ['message'], operation: ['send'] }),
			);
			const draftGet = parameter(
				'messageId',
				'Draft ID',
				show({ resource: ['draft'], operation: ['get'] }),
			);
			const draftSend = parameter(
				'messageId',
				'Draft ID to send',
				show({ resource: ['draft'], operation: ['send'] }),
			);

			const result = extractFiles({
				nodes: [nodeVersion({ properties: [messageGet, messageSend, draftGet, draftSend] })],
			});

			assert.deepEqual(result.nodeFile().nodeView, {
				'messageId.displayName': 'Message ID',
				'messageId.resource.draft.displayName': 'Draft ID',
				'messageId.resource.draft.operation.send.displayName': 'Draft ID to send',
			});
			assert.equal(result.stderr.includes(CONFLICT_MESSAGE_START), false);
		});

		it('writes a key with the operation for the text of an older version', () => {
			const result = extractFiles({
				nodes: [
					nodeVersion({
						version: 1,
						properties: [parameter('table', 'Table', show({ operation: ['insert'] }))],
					}),
					nodeVersion({ version: 2, properties: [parameter('table', 'Table name')] }),
				],
			});

			assert.deepEqual(result.nodeFile().nodeView, {
				'table.displayName': 'Table name',
				'table.operation.insert.displayName': 'Table',
			});
			assert.equal(result.stderr.includes(CONFLICT_MESSAGE_START), false);
		});

		it('does not write a key that would change the text of another version', () => {
			const result = extractFiles({
				nodes: [
					nodeVersion({
						version: 1,
						properties: [parameter('table', 'Table', show({ operation: ['insert'] }))],
					}),
					nodeVersion({
						version: 2,
						properties: [parameter('table', 'Table name', show({ operation: ['insert'] }))],
					}),
				],
			});

			assert.deepEqual(result.nodeFile().nodeView, {});
			assert.ok(result.stderr.includes(`${CONFLICT_MESSAGE_START}1. `), result.stderr);
		});

		it('writes no key and lists the texts in sorted order when a context cannot tell them apart', () => {
			const result = extractFiles({
				nodes: [
					nodeVersion({ properties: [parameter('query', 'Second'), parameter('query', 'First')] }),
				],
			});

			assert.equal('query.displayName' in result.nodeFile().nodeView, false);
			assert.ok(result.stderr.includes('query.displayName: "First" | "Second"'), result.stderr);
		});

		it('writes no key with a context that would give a wrong text to a key that has a conflict', () => {
			const result = extractFiles({
				nodes: [
					nodeVersion({
						properties: [
							parameter('id', 'Common', show({ resource: ['first'] })),
							parameter('id', 'Common', show({ resource: ['second'] })),
							parameter('id', 'Ticket ID', show({ resource: ['third'], operation: ['get'] })),
							parameter('id', 'Suspended ID', show({ resource: ['third'], operation: ['get'] })),
						],
					}),
				],
			});

			assert.deepEqual(result.nodeFile().nodeView, {});
			assert.ok(
				result.stderr.includes('id.displayName: "Common" | "Suspended ID" | "Ticket ID"'),
				result.stderr,
			);
		});

		it('ignores a resource or an operation with a dot in its value', () => {
			const dotted = parameter('table', 'Table v1', show({ operation: ['v1.0'] }));

			const result = extractFiles({
				nodes: [nodeVersion({ properties: [dotted, parameter('table', 'Table')] })],
			});

			assert.deepEqual(result.nodeFile().nodeView, {});
			assert.ok(result.stderr.includes('table.displayName: "Table" | "Table v1"'), result.stderr);
		});
	});
});

describe('credential file', () => {
	it('writes a flat object with the text of each property', () => {
		const result = extractFiles({
			nodes: [nodeVersion({ credentials: [{ name: 'gmailOAuth2' }] })],
			credentials: [credentialType('gmailOAuth2', { properties: [parameter('scope', 'Scope')] })],
		});

		assert.deepEqual(result.credentialFile('gmailOAuth2'), { 'scope.displayName': 'Scope' });
	});
});

describe('credential types of the selected nodes', () => {
	const credentials = [
		credentialType('gmailOAuth2', {
			extendsNames: ['googleOAuth2Api'],
			properties: [parameter('scope', 'Scope')],
		}),
		credentialType('googleOAuth2Api', {
			extendsNames: ['oAuth2Api'],
			properties: [parameter('clientId', 'Client ID')],
		}),
		credentialType('oAuth2Api', { properties: [parameter('grantType', 'Grant Type')] }),
		credentialType('googleApi', { properties: [parameter('email', 'Email')] }),
	];

	it('writes no credential file without --includeCredentials', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({
					credentials: [{ name: 'gmailOAuth2' }],
					properties: [
						parameter('authType', 'Auth Type', {
							type: 'credentialsSelect',
							credentialTypes: ['extends:oAuth2Api'],
						}),
					],
				}),
			],
		});

		assert.deepEqual(result.files, ['nodes/n8n-nodes-base.gmail.json']);
		assert.equal(
			result.stderr,
			`Node files: 1. Credential files: 0. Keys: 3. Output folder: ${result.outputDir}.\n`,
		);
	});

	it('adds the credential types of every version and the parent types of each', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({ version: 1, credentials: [{ name: 'gmailOAuth2' }] }),
				nodeVersion({ version: 2, credentials: [{ name: 'googleApi' }] }),
			],
			credentials,
		});

		assert.deepEqual(result.credentialTypes, [
			'gmailOAuth2',
			'googleApi',
			'googleOAuth2Api',
			'oAuth2Api',
		]);
	});

	it('uses only the credential types of the requested nodes', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({ name: 'n8n-nodes-base.gmail', credentials: [{ name: 'gmailOAuth2' }] }),
				nodeVersion({ name: 'n8n-nodes-base.set', credentials: [{ name: 'googleApi' }] }),
			],
			credentials,
			requestedNodes: ['n8n-nodes-base.set'],
		});

		assert.deepEqual(result.credentialTypes, ['googleApi']);
	});

	it('ends the walk of a parent chain that loops back', () => {
		const result = extractFiles({
			nodes: [nodeVersion({ credentials: [{ name: 'cycleA' }] })],
			credentials: [
				credentialType('cycleA', { extendsNames: ['cycleB'], properties: [parameter('a', 'A')] }),
				credentialType('cycleB', { extendsNames: ['cycleA'], properties: [parameter('b', 'B')] }),
			],
		});

		assert.deepEqual(result.credentialTypes, ['cycleA', 'cycleB']);
	});

	it('tells the operator about a credential type that the input lacks', () => {
		const result = extractFiles({
			nodes: [nodeVersion({ credentials: [{ name: 'missingApi' }] })],
			credentials: [],
		});

		assert.deepEqual(result.credentialTypes, []);
		assert.equal(
			result.stderr,
			[
				`Credential type "missingApi" is not in ${result.credentialsPath}. No file written for it.`,
				`Node files: 1. Credential files: 0. Keys: 2. Output folder: ${result.outputDir}.`,
				'',
			].join('\n'),
		);
	});

	it('writes no file for a credential type that has no text', () => {
		const result = extractFiles({
			nodes: [nodeVersion({ credentials: [{ name: 'emptyApi' }] })],
			credentials: [credentialType('emptyApi')],
		});

		assert.deepEqual(result.credentialTypes, []);
		assert.equal(
			result.stderr,
			`Node files: 1. Credential files: 0. Keys: 2. Output folder: ${result.outputDir}.\n`,
		);
	});
});

describe('credential types of a credentialsSelect parameter', () => {
	function selectableCredential(name, { extendsNames, ...flags } = {}) {
		const properties = [parameter('token', `${name} token`)];
		return { ...credentialType(name, { properties, extendsNames }), ...flags };
	}

	function httpRequest(credentialTypes) {
		return nodeVersion({
			name: 'n8n-nodes-base.httpRequest',
			properties: [
				parameter('authType', 'Auth Type', { type: 'credentialsSelect', credentialTypes }),
			],
		});
	}

	function writtenCredentialTypes(nodes, credentials, requestedNodes = []) {
		return extractFiles({ nodes, credentials, requestedNodes }).credentialTypes;
	}

	it('adds the visible credential types that have a field that the filter names', () => {
		const credentials = [
			selectableCredential('httpBearerAuth', { genericAuth: true }),
			selectableCredential('hiddenGenericAuth', { genericAuth: true, hidden: true }),
			selectableCredential('slackApi', { authenticate: {} }),
		];

		const types = writtenCredentialTypes([httpRequest(['has:genericAuth'])], credentials);

		assert.deepEqual(types, ['httpBearerAuth']);
	});

	it('leaves out the generic credential types for the filter has:authenticate', () => {
		const credentials = [
			selectableCredential('httpBearerAuth', { genericAuth: true, authenticate: {} }),
			selectableCredential('slackApi', { authenticate: {} }),
		];

		const types = writtenCredentialTypes([httpRequest(['has:authenticate'])], credentials);

		assert.deepEqual(types, ['slackApi']);
	});

	it('adds the credential types that extend a named type, also through a parent', () => {
		const credentials = [
			selectableCredential('oAuth2Api'),
			selectableCredential('googleOAuth2Api', { extendsNames: ['oAuth2Api'] }),
			selectableCredential('gmailOAuth2', { extendsNames: ['googleOAuth2Api'] }),
			selectableCredential('plainApi'),
		];

		const types = writtenCredentialTypes([httpRequest(['extends:oAuth2Api'])], credentials);

		assert.deepEqual(types, ['gmailOAuth2', 'googleOAuth2Api', 'oAuth2Api']);
	});

	it('finds a credentialsSelect parameter inside a collection', () => {
		const nodeWithCollection = nodeVersion({
			name: 'n8n-nodes-base.httpRequest',
			properties: [
				parameter('options', 'Options', {
					type: 'collection',
					options: [
						parameter('auth', 'Auth', {
							type: 'credentialsSelect',
							credentialTypes: ['has:genericAuth'],
						}),
					],
				}),
			],
		});
		const credentials = [selectableCredential('httpBearerAuth', { genericAuth: true })];

		const types = writtenCredentialTypes([nodeWithCollection], credentials);

		assert.deepEqual(types, ['httpBearerAuth']);
	});

	it('leaves out a credential type that is restricted to other nodes', () => {
		const credentials = [
			selectableCredential('restrictedApi', {
				genericAuth: true,
				restrictToSupportedNodes: true,
				supportedNodes: ['n8n-nodes-base.slack'],
			}),
			selectableCredential('allowedApi', {
				genericAuth: true,
				restrictToSupportedNodes: true,
				supportedNodes: ['n8n-nodes-base.httpRequest'],
			}),
		];

		const types = writtenCredentialTypes([httpRequest(['has:genericAuth'])], credentials);

		assert.deepEqual(types, ['allowedApi']);
	});

	it('does not use the filters of a node that is not selected', () => {
		const nodes = [httpRequest(['has:genericAuth']), nodeVersion({ name: 'n8n-nodes-base.gmail' })];
		const credentials = [selectableCredential('httpBearerAuth', { genericAuth: true })];

		const types = writtenCredentialTypes(nodes, credentials, ['n8n-nodes-base.gmail']);

		assert.deepEqual(types, []);
	});

	it('stops at a cycle in the extends chain', () => {
		const credentials = [
			selectableCredential('cycleA', { extendsNames: ['cycleB'] }),
			selectableCredential('cycleB', { extendsNames: ['cycleA'] }),
			selectableCredential('targetApi'),
		];

		const types = writtenCredentialTypes([httpRequest(['extends:targetApi'])], credentials);

		assert.deepEqual(types, []);
	});
});

describe('selection of node types', () => {
	const toolNodes = [
		nodeVersion({ name: 'x.gmail', usableAsTool: true }),
		nodeVersion({ name: 'x.gmailTool' }),
		nodeVersion({ name: 'x.slack', usableAsTool: true }),
		nodeVersion({ name: 'x.slackHitlTool' }),
		nodeVersion({ name: 'x.agent' }),
		nodeVersion({ name: 'x.agentTool' }),
	];

	it('writes every node type without --node, except the tool variants', () => {
		const result = extractFiles({ nodes: toolNodes });

		assert.deepEqual(result.nodeTypes, ['x.agent', 'x.agentTool', 'x.gmail', 'x.slack']);
	});

	it('stops with the base type when a requested type is a tool variant', () => {
		const result = runCommand({ nodes: toolNodes, requestedNodes: ['x.gmailTool'] });

		assert.equal(result.status, 1);
		assert.equal(
			result.stderr,
			'"x.gmailTool" is the tool variant of "x.gmail". Tool variants stay in English. Select "x.gmail" instead.\n',
		);
		assert.deepEqual(result.files, []);
	});

	it('stops with similar node types when a requested type is unknown', () => {
		const result = runCommand({
			nodes: [
				nodeVersion({ name: 'n8n-nodes-base.gmail' }),
				nodeVersion({ name: 'n8n-nodes-base.slack', displayName: 'Slack' }),
			],
			requestedNodes: ['n8n-nodes-base.gmial'],
		});

		assert.equal(result.status, 1);
		assert.equal(
			result.stderr,
			'Unknown node type "n8n-nodes-base.gmial". Similar node types: n8n-nodes-base.gmail.\n',
		);
		assert.deepEqual(result.files, []);
	});

	it('does not suggest a tool variant for an unknown node type', () => {
		const result = runCommand({
			nodes: [
				nodeVersion({ name: 'n8n-nodes-base.slack', displayName: 'Slack', usableAsTool: true }),
				nodeVersion({ name: 'n8n-nodes-base.slackTool', displayName: 'Slack Tool' }),
			],
			requestedNodes: ['n8n-nodes-base.slackTol'],
		});

		assert.equal(result.status, 1);
		assert.equal(
			result.stderr,
			'Unknown node type "n8n-nodes-base.slackTol". Similar node types: n8n-nodes-base.slack.\n',
		);
	});

	it('tells the operator to check nodes.json when no type is similar', () => {
		const result = runCommand({
			nodes: [nodeVersion()],
			requestedNodes: ['n8n-nodes-base.zzzzzzzzz'],
		});

		assert.equal(result.status, 1);
		assert.equal(
			result.stderr,
			'Unknown node type "n8n-nodes-base.zzzzzzzzz". Check the node types in nodes.json.\n',
		);
	});

	it('writes no file for a known node when another requested node is unknown', () => {
		const result = runCommand({
			nodes: [nodeVersion({ name: 'n8n-nodes-base.gmail' })],
			requestedNodes: ['n8n-nodes-base.gmail', 'n8n-nodes-base.gmial'],
		});

		assert.equal(result.status, 1);
		assert.deepEqual(result.files, []);
	});

	it('gives a hint for a trigger node that the selection leaves out', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({ name: 'n8n-nodes-base.gmail' }),
				nodeVersion({ name: 'n8n-nodes-base.gmailTrigger', displayName: 'Gmail Trigger' }),
			],
			requestedNodes: ['n8n-nodes-base.gmail'],
		});

		assert.equal(
			result.stderr,
			[
				'n8n-nodes-base.gmail has the trigger node n8n-nodes-base.gmailTrigger. Add --node n8n-nodes-base.gmailTrigger to also write its file.',
				`Node files: 1. Credential files: 0. Keys: 2. Output folder: ${result.outputDir}.`,
				'',
			].join('\n'),
		);
	});

	it('gives no hint when the selection has the trigger node too', () => {
		const result = extractFiles({
			nodes: [
				nodeVersion({ name: 'n8n-nodes-base.gmail' }),
				nodeVersion({ name: 'n8n-nodes-base.gmailTrigger', displayName: 'Gmail Trigger' }),
			],
			requestedNodes: ['n8n-nodes-base.gmail', 'n8n-nodes-base.gmailTrigger'],
		});

		assert.equal(
			result.stderr,
			`Node files: 2. Credential files: 0. Keys: 4. Output folder: ${result.outputDir}.\n`,
		);
	});
});

describe('command line', () => {
	const cliNodes = [
		nodeVersion({
			name: 'n8n-nodes-base.gmail',
			properties: [parameter('query', 'Query')],
			credentials: [{ name: 'gmailOAuth2' }],
		}),
		nodeVersion({ name: 'n8n-nodes-base.gmailTrigger', displayName: 'Gmail Trigger' }),
		nodeVersion({ name: '@n8n/n8n-nodes-langchain.agent', displayName: 'AI Agent' }),
	];
	const cliCredentials = [
		credentialType('gmailOAuth2', { properties: [parameter('scope', 'Scope')] }),
	];

	it('writes the node and credential files as tab-indented JSON and exits with 0', () => {
		const result = runCommand({
			nodes: cliNodes,
			credentials: cliCredentials,
			requestedNodes: ['n8n-nodes-base.gmail', '@n8n/n8n-nodes-langchain.agent'],
		});

		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, '');
		assert.deepEqual(result.files, [
			'credentials/gmailOAuth2.json',
			'nodes/@n8n/n8n-nodes-langchain.agent.json',
			'nodes/n8n-nodes-base.gmail.json',
		]);
		assert.equal(
			readFileSync(join(result.outputDir, 'nodes', 'n8n-nodes-base.gmail.json'), 'utf8'),
			`${JSON.stringify(
				{
					header: { description: 'Gmail node', displayName: 'Gmail' },
					nodeView: { 'query.displayName': 'Query' },
				},
				null,
				'\t',
			)}\n`,
		);
	});

	it('writes the trigger hint and the summary with the counts on stderr', () => {
		const result = runCommand({
			nodes: cliNodes,
			credentials: cliCredentials,
			requestedNodes: ['n8n-nodes-base.gmail'],
		});

		assert.equal(
			result.stderr,
			[
				'n8n-nodes-base.gmail has the trigger node n8n-nodes-base.gmailTrigger. Add --node n8n-nodes-base.gmailTrigger to also write its file.',
				`Node files: 1. Credential files: 1. Keys: 4. Output folder: ${result.outputDir}.`,
				'',
			].join('\n'),
		);
	});

	it('exits with 1 and prints the usage text when --output is missing', () => {
		const result = runScript(['--nodes', 'nodes.json']);

		assert.equal(result.status, 1);
		assert.equal(result.stderr, USAGE);
	});

	it('exits with 1 and prints the usage text when --includeCredentials has no --credentials', () => {
		const result = runScript([
			'--nodes',
			'nodes.json',
			'--includeCredentials',
			'--output',
			'translations-output',
		]);

		assert.equal(result.status, 1);
		assert.equal(result.stderr, USAGE);
	});

	it('exits with 1 when --credentials is used without --includeCredentials', () => {
		const result = runScript([
			'--nodes',
			'nodes.json',
			'--credentials',
			'credentials.json',
			'--output',
			'translations-output',
		]);

		assert.equal(result.status, 1);
		assert.equal(
			result.stderr,
			`The option --credentials needs the option --includeCredentials.\n${USAGE}`,
		);
	});

	it('exits with 1 and prints the usage text for an unknown option', () => {
		const result = runScript(['--unknown']);

		assert.equal(result.status, 1);
		assert.ok(result.stderr.includes("Unknown option '--unknown'"), result.stderr);
		assert.ok(result.stderr.endsWith(USAGE), result.stderr);
	});

	it('reads an input file that starts with a byte order mark', () => {
		const directory = createDirectory();
		const nodesPath = join(directory, 'nodes.json');
		const credentialsPath = join(directory, 'credentials.json');
		const outputDir = join(directory, 'output');
		writeFileSync(nodesPath, `\uFEFF${JSON.stringify(cliNodes)}`);
		writeJson(credentialsPath, cliCredentials);

		const result = runScript([
			'--nodes',
			nodesPath,
			'--includeCredentials',
			'--credentials',
			credentialsPath,
			'--node',
			'n8n-nodes-base.gmail',
			'--output',
			outputDir,
		]);

		assert.equal(result.status, 0, result.stderr);
		assert.ok(existsSync(join(outputDir, 'nodes', 'n8n-nodes-base.gmail.json')));
	});

	it('exits with 1 when an input file is a JSON object, not an array', () => {
		const directory = createDirectory();
		const nodesPath = join(directory, 'nodes.json');
		const credentialsPath = join(directory, 'credentials.json');
		writeJson(nodesPath, cliNodes);
		writeFileSync(credentialsPath, '{}');

		const result = runScript([
			'--nodes',
			nodesPath,
			'--includeCredentials',
			'--credentials',
			credentialsPath,
			'--output',
			join(directory, 'output'),
		]);

		assert.equal(result.status, 1);
		assert.equal(result.stderr, `${credentialsPath} must contain a JSON array.\n`);
	});

	it('runs when the path to the script is a symbolic link', () => {
		const directory = createDirectory();
		const nodesPath = join(directory, 'nodes.json');
		const credentialsPath = join(directory, 'credentials.json');
		const outputDir = join(directory, 'output');
		const linkPath = join(directory, 'extract-node-translations-link.mjs');
		writeJson(nodesPath, cliNodes);
		writeJson(credentialsPath, cliCredentials);
		symlinkSync(SCRIPT_PATH, linkPath);

		const result = runScript(
			[
				'--nodes',
				nodesPath,
				'--includeCredentials',
				'--credentials',
				credentialsPath,
				'--output',
				outputDir,
			],
			linkPath,
		);

		assert.equal(result.status, 0, result.stderr);
		assert.ok(existsSync(join(outputDir, 'nodes', 'n8n-nodes-base.gmail.json')));
	});

	it('exits with 1 when an input file does not exist', () => {
		const directory = createDirectory();
		const missingPath = join(directory, 'missing.json');
		const credentialsPath = join(directory, 'credentials.json');
		writeJson(credentialsPath, cliCredentials);

		const result = runScript([
			'--nodes',
			missingPath,
			'--includeCredentials',
			'--credentials',
			credentialsPath,
			'--output',
			join(directory, 'output'),
		]);

		assert.equal(result.status, 1);
		assert.ok(result.stderr.startsWith(`Cannot read ${missingPath}: ENOENT`), result.stderr);
	});

	it('refuses a node type whose file would leave the output folder', () => {
		const result = runCommand({
			nodes: [nodeVersion({ name: '../escape' })],
			requestedNodes: ['../escape'],
		});

		assert.equal(result.status, 1);
		assert.equal(result.stderr, 'Type "../escape" is not a valid file name.\n');
		assert.deepEqual(result.files, []);
	});
});
