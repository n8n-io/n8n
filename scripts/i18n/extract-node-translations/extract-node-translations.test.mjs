import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
	buildCredentialTranslationFile,
	buildNodeTranslationFile,
	extractNodeTranslations,
} from './extract-node-translations.lib.mjs';
import { run } from './extract-node-translations.mjs';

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
		const file = buildNodeTranslationFile([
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
		]);

		assert.deepEqual(file.nodeView, {
			'query.displayName': 'Query',
			'query.description': 'Search text',
			'query.placeholder': 'Type here',
			'query.hint': 'Use quotes',
			'query.multipleValueButtonText': 'Add value',
			'query.addOptionalFieldButtonText': 'Add field',
		});
	});

	it('writes the name, description and action of a dropdown entry under its value', () => {
		const file = buildNodeTranslationFile([
			nodeVersion({
				properties: [
					{
						displayName: 'Operation',
						name: 'operation',
						type: 'options',
						default: 'get',
						options: [
							{ name: 'Get', value: 'get', description: 'Get a message', action: 'Get a message' },
							{ name: 'Count', value: 2, action: 'Count messages' },
						],
					},
				],
			}),
		]);

		assert.deepEqual(file.nodeView, {
			'operation.displayName': 'Operation',
			'operation.options.get.displayName': 'Get',
			'operation.options.get.description': 'Get a message',
			'operation.options.get.action': 'Get a message',
			'operation.options.2.displayName': 'Count',
			'operation.options.2.action': 'Count messages',
		});
	});

	it('writes the fields of a collection and the groups of a fixed collection', () => {
		const file = buildNodeTranslationFile([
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
		]);

		assert.deepEqual(file.nodeView, {
			'additionalFields.displayName': 'Additional Fields',
			'additionalFields.options.label.displayName': 'Label',
			'additionalFields.options.mode.displayName': 'Mode',
			'additionalFields.options.mode.options.fast.displayName': 'Fast',
			'filters.displayName': 'Filters',
			'filters.options.rule.displayName': 'Rule',
			'filters.options.rule.values.field.displayName': 'Field',
		});
	});

	it('writes an object for a key with two English texts and a string for equal texts', () => {
		const file = buildNodeTranslationFile([
			nodeVersion({
				version: 1,
				properties: [parameter('messageId', 'Message ID'), parameter('threadId', 'Thread')],
			}),
			nodeVersion({
				version: 2,
				properties: [parameter('messageId', 'Draft ID'), parameter('threadId', 'Thread')],
			}),
		]);

		assert.deepEqual(file.nodeView['messageId.displayName'], {
			'Draft ID': 'Draft ID',
			'Message ID': 'Message ID',
		});
		assert.equal(file.nodeView['threadId.displayName'], 'Thread');
	});

	it('keeps the parameters of every version', () => {
		const file = buildNodeTranslationFile([
			nodeVersion({ version: 1, properties: [parameter('oldOnly', 'Old')] }),
			nodeVersion({ version: 2, properties: [parameter('newOnly', 'New')] }),
		]);

		assert.deepEqual(file.nodeView, {
			'oldOnly.displayName': 'Old',
			'newOnly.displayName': 'New',
		});
	});

	it('writes an object for a display name that differs between versions', () => {
		const file = buildNodeTranslationFile(setVersions);

		assert.deepEqual(file.header.displayName, {
			'Edit Fields (Set)': 'Edit Fields (Set)',
			Set: 'Set',
		});
	});

	it('leaves out a key whose only text is empty', () => {
		const file = buildNodeTranslationFile([
			nodeVersion({ properties: [parameter('query', 'Query', { description: '' })] }),
		]);

		assert.equal('query.description' in file.nodeView, false);
	});

	it('keeps an empty text apart when another text exists for the same key', () => {
		const file = buildNodeTranslationFile([
			nodeVersion({
				version: 1,
				properties: [parameter('query', 'Query', { description: '' })],
			}),
			nodeVersion({
				version: 2,
				properties: [parameter('query', 'Query', { description: 'Search text' })],
			}),
		]);

		assert.deepEqual(file.nodeView['query.description'], { 'Search text': 'Search text' });
	});

	it('writes defaultName for every version when one default name differs from its display name', () => {
		const file = buildNodeTranslationFile(setVersions);

		assert.deepEqual(file.header.defaultName, { 'Edit Fields': 'Edit Fields', Set: 'Set' });
	});

	it('writes no defaultName when every default name equals its display name', () => {
		const file = buildNodeTranslationFile([nodeVersion()]);

		assert.equal('defaultName' in file.header, false);
	});

	it('sorts the keys of each section and the texts of each object', () => {
		const file = buildNodeTranslationFile([
			nodeVersion({
				version: 1,
				properties: [parameter('zeta', 'Z'), parameter('alpha', 'A')],
			}),
			nodeVersion({ version: 2, properties: [parameter('zeta', 'Zed')] }),
		]);

		assert.deepEqual(Object.keys(file), ['header', 'nodeView']);
		assert.deepEqual(Object.keys(file.nodeView), Object.keys(file.nodeView).sort());
		assert.deepEqual(Object.keys(file.nodeView['zeta.displayName']), ['Z', 'Zed']);
	});
});

describe('credential file', () => {
	it('writes a flat object with the text of each property', () => {
		const file = buildCredentialTranslationFile(
			credentialType('gmailOAuth2', { properties: [parameter('scope', 'Scope')] }),
		);

		assert.deepEqual(file, { 'scope.displayName': 'Scope' });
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

	it('adds the credential types of every version and the parent types of each', () => {
		const { credentialFiles } = extractNodeTranslations({
			nodeDescriptions: [
				nodeVersion({ version: 1, credentials: [{ name: 'gmailOAuth2' }] }),
				nodeVersion({ version: 2, credentials: [{ name: 'googleApi' }] }),
			],
			credentialTypes: credentials,
		});

		assert.deepEqual(
			credentialFiles.map(({ type }) => type),
			['gmailOAuth2', 'googleApi', 'googleOAuth2Api', 'oAuth2Api'],
		);
	});

	it('uses only the credential types of the requested nodes', () => {
		const { credentialFiles } = extractNodeTranslations({
			nodeDescriptions: [
				nodeVersion({ name: 'n8n-nodes-base.gmail', credentials: [{ name: 'gmailOAuth2' }] }),
				nodeVersion({ name: 'n8n-nodes-base.set', credentials: [{ name: 'googleApi' }] }),
			],
			credentialTypes: credentials,
			requestedTypes: ['n8n-nodes-base.set'],
		});

		assert.deepEqual(
			credentialFiles.map(({ type }) => type),
			['googleApi'],
		);
	});

	it('ends the walk of a parent chain that loops back', () => {
		const cyclicCredentials = [
			credentialType('cycleA', {
				extendsNames: ['cycleB'],
				properties: [parameter('a', 'A')],
			}),
			credentialType('cycleB', {
				extendsNames: ['cycleA'],
				properties: [parameter('b', 'B')],
			}),
		];

		const { credentialFiles } = extractNodeTranslations({
			nodeDescriptions: [nodeVersion({ credentials: [{ name: 'cycleA' }] })],
			credentialTypes: cyclicCredentials,
		});

		assert.deepEqual(
			credentialFiles.map(({ type }) => type),
			['cycleA', 'cycleB'],
		);
	});

	it('lists a credential type that the input lacks as missing', () => {
		const { credentialFiles, missingCredentialTypes } = extractNodeTranslations({
			nodeDescriptions: [nodeVersion({ credentials: [{ name: 'missingApi' }] })],
			credentialTypes: [],
		});

		assert.deepEqual(credentialFiles, []);
		assert.deepEqual(missingCredentialTypes, ['missingApi']);
	});

	it('leaves out a credential type that has no text', () => {
		const { credentialFiles, missingCredentialTypes } = extractNodeTranslations({
			nodeDescriptions: [nodeVersion({ credentials: [{ name: 'emptyApi' }] })],
			credentialTypes: [credentialType('emptyApi')],
		});

		assert.deepEqual(credentialFiles, []);
		assert.deepEqual(missingCredentialTypes, []);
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

	it('leaves out the tool variants and keeps a real node type that ends with Tool', () => {
		const { nodeFiles } = extractNodeTranslations({
			nodeDescriptions: toolNodes,
			credentialTypes: [],
		});

		assert.deepEqual(
			nodeFiles.map(({ type }) => type),
			['x.agent', 'x.agentTool', 'x.gmail', 'x.slack'],
		);
	});

	it('throws with the base type when a requested type is a tool variant', () => {
		assert.throws(
			() =>
				extractNodeTranslations({
					nodeDescriptions: toolNodes,
					credentialTypes: [],
					requestedTypes: ['x.gmailTool'],
				}),
			{
				message:
					'"x.gmailTool" is the tool variant of "x.gmail". Tool variants stay in English. Select "x.gmail" instead.',
			},
		);
	});

	it('throws with similar node types when a requested type is unknown', () => {
		const nodeDescriptions = [
			nodeVersion({ name: 'n8n-nodes-base.gmail' }),
			nodeVersion({ name: 'n8n-nodes-base.slack', displayName: 'Slack' }),
		];

		assert.throws(
			() =>
				extractNodeTranslations({
					nodeDescriptions,
					credentialTypes: [],
					requestedTypes: ['n8n-nodes-base.gmial'],
				}),
			{
				message:
					'Unknown node type "n8n-nodes-base.gmial". Similar node types: n8n-nodes-base.gmail.',
			},
		);
	});

	it('tells the operator to check nodes.json when no type is similar', () => {
		assert.throws(
			() =>
				extractNodeTranslations({
					nodeDescriptions: [nodeVersion()],
					credentialTypes: [],
					requestedTypes: ['n8n-nodes-base.zzzzzzzzz'],
				}),
			{
				message:
					'Unknown node type "n8n-nodes-base.zzzzzzzzz". Check the node types in nodes.json.',
			},
		);
	});

	it('gives a hint for a trigger node that the selection leaves out', () => {
		const { triggerHints } = extractNodeTranslations({
			nodeDescriptions: [
				nodeVersion({ name: 'n8n-nodes-base.gmail' }),
				nodeVersion({ name: 'n8n-nodes-base.gmailTrigger', displayName: 'Gmail Trigger' }),
			],
			credentialTypes: [],
			requestedTypes: ['n8n-nodes-base.gmail'],
		});

		assert.deepEqual(triggerHints, [
			{ type: 'n8n-nodes-base.gmail', triggerType: 'n8n-nodes-base.gmailTrigger' },
		]);
	});

	it('gives no hint when the selection has the trigger node too', () => {
		const { triggerHints } = extractNodeTranslations({
			nodeDescriptions: [
				nodeVersion({ name: 'n8n-nodes-base.gmail' }),
				nodeVersion({ name: 'n8n-nodes-base.gmailTrigger', displayName: 'Gmail Trigger' }),
			],
			credentialTypes: [],
			requestedTypes: ['n8n-nodes-base.gmail', 'n8n-nodes-base.gmailTrigger'],
		});

		assert.deepEqual(triggerHints, []);
	});
});

describe('command line', () => {
	function captureStderr() {
		let text = '';
		return {
			stderr: { write: (chunk) => (text += chunk) },
			read: () => text,
		};
	}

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

	function createInputs(directory, { nodes = cliNodes, credentials = cliCredentials } = {}) {
		const nodesPath = join(directory, 'nodes.json');
		const credentialsPath = join(directory, 'credentials.json');
		writeJson(nodesPath, nodes);
		writeJson(credentialsPath, credentials);
		return { nodesPath, credentialsPath, outputDir: join(directory, 'de') };
	}

	it('writes the node and credential files as tab-indented JSON and returns 0', async () => {
		const directory = createDirectory();
		const { nodesPath, credentialsPath, outputDir } = createInputs(directory);
		const io = captureStderr();

		const code = await run({
			argv: [
				'--nodes',
				nodesPath,
				'--credentials',
				credentialsPath,
				'--node',
				'n8n-nodes-base.gmail',
				'--node',
				'@n8n/n8n-nodes-langchain.agent',
				'--output',
				outputDir,
			],
			...io,
		});

		assert.equal(code, 0);
		const gmailPath = join(outputDir, 'nodes', 'n8n-nodes-base.gmail.json');
		assert.equal(
			readFileSync(gmailPath, 'utf8'),
			`${JSON.stringify(
				{
					header: { description: 'Gmail node', displayName: 'Gmail' },
					nodeView: { 'query.displayName': 'Query' },
				},
				null,
				'\t',
			)}\n`,
		);
		assert.equal(
			existsSync(join(outputDir, 'nodes', '@n8n', 'n8n-nodes-langchain.agent.json')),
			true,
		);
		assert.equal(existsSync(join(outputDir, 'credentials', 'gmailOAuth2.json')), true);
	});

	it('writes the trigger hint and the summary with the counts on stderr', async () => {
		const directory = createDirectory();
		const { nodesPath, credentialsPath, outputDir } = createInputs(directory);
		const io = captureStderr();

		await run({
			argv: [
				'--nodes',
				nodesPath,
				'--credentials',
				credentialsPath,
				'--node',
				'n8n-nodes-base.gmail',
				'--output',
				outputDir,
			],
			...io,
		});

		assert.equal(
			io.read(),
			[
				'n8n-nodes-base.gmail has the trigger node n8n-nodes-base.gmailTrigger. Add --node n8n-nodes-base.gmailTrigger to also write its file.',
				`Wrote 1 node file and 1 credential file with 4 keys to ${outputDir}.`,
				'',
			].join('\n'),
		);
	});

	it('returns 1, suggests a node type and writes no file for an unknown --node', async () => {
		const directory = createDirectory();
		const { nodesPath, credentialsPath, outputDir } = createInputs(directory);
		const io = captureStderr();

		const code = await run({
			argv: [
				'--nodes',
				nodesPath,
				'--credentials',
				credentialsPath,
				'--node',
				'n8n-nodes-base.gmial',
				'--output',
				outputDir,
			],
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /Similar node types: n8n-nodes-base\.gmail\./);
		assert.equal(existsSync(join(outputDir, 'nodes')), false);
		assert.equal(existsSync(join(outputDir, 'credentials')), false);
	});

	it('returns 1 with the usage text when --output is missing', async () => {
		const directory = createDirectory();
		const { nodesPath, credentialsPath } = createInputs(directory);
		const io = captureStderr();

		const code = await run({
			argv: ['--nodes', nodesPath, '--credentials', credentialsPath],
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /^Usage: node scripts\/i18n\/extract-node-translations\//);
	});

	it('returns 1 with the parser message for an unknown option', async () => {
		const io = captureStderr();

		const code = await run({ argv: ['--unknown'], ...io });

		assert.equal(code, 1);
		assert.match(io.read(), /Unknown option '--unknown'/);
	});

	it('reads an input file that starts with a byte order mark', async () => {
		const directory = createDirectory();
		const { credentialsPath, outputDir } = createInputs(directory);
		const nodesPath = join(directory, 'bom-nodes.json');
		writeFileSync(nodesPath, `﻿${JSON.stringify(cliNodes)}`);
		const io = captureStderr();

		const code = await run({
			argv: [
				'--nodes',
				nodesPath,
				'--credentials',
				credentialsPath,
				'--node',
				'n8n-nodes-base.gmail',
				'--output',
				outputDir,
			],
			...io,
		});

		assert.equal(code, 0);
		assert.equal(existsSync(join(outputDir, 'nodes', 'n8n-nodes-base.gmail.json')), true);
	});

	it('returns 1 when an input file is a JSON object, not an array', async () => {
		const directory = createDirectory();
		const { nodesPath, outputDir } = createInputs(directory);
		const credentialsPath = join(directory, 'object-credentials.json');
		writeFileSync(credentialsPath, '{}');
		const io = captureStderr();

		const code = await run({
			argv: ['--nodes', nodesPath, '--credentials', credentialsPath, '--output', outputDir],
			...io,
		});

		assert.equal(code, 1);
		assert.equal(io.read(), `${credentialsPath} must contain a JSON array.\n`);
	});

	it('refuses a node type whose file would leave the output folder', async () => {
		const directory = createDirectory();
		const { nodesPath, credentialsPath, outputDir } = createInputs(directory, {
			nodes: [nodeVersion({ name: '../escape' })],
			credentials: [],
		});
		const io = captureStderr();

		const code = await run({
			argv: [
				'--nodes',
				nodesPath,
				'--credentials',
				credentialsPath,
				'--node',
				'../escape',
				'--output',
				outputDir,
			],
			...io,
		});

		assert.equal(code, 1);
		assert.equal(io.read(), 'Type "../escape" is not a valid file name.\n');
		assert.equal(existsSync(join(outputDir, 'escape.json')), false);
		assert.equal(existsSync(join(outputDir, 'nodes')), false);
	});
});

describe('command line with an instance', () => {
	const authToken = 'session-token';
	const servers = [];

	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
	});

	/** Starts a server that behaves like the sign-in and the type files of an instance. */
	async function startInstance({ mfaCode } = {}) {
		const server = createServer((request, response) => {
			const send = (status, body, headers = {}) => {
				response.writeHead(status, { 'content-type': 'application/json', ...headers });
				response.end(JSON.stringify(body));
			};

			if (request.method === 'POST' && request.url === '/rest/login') {
				let body = '';
				request.on('data', (chunk) => (body += chunk));
				request.on('end', () => {
					const login = JSON.parse(body);
					const isValid =
						login.emailOrLdapLoginId === 'owner@example.com' &&
						login.password === 'secret' &&
						login.mfaCode === mfaCode;
					if (!isValid) return send(401, { message: 'Wrong username or password.' });
					send(200, {}, { 'set-cookie': `n8n-auth=${authToken}; Path=/; HttpOnly` });
				});
				return;
			}

			const hasSession = request.headers.cookie === `n8n-auth=${authToken}`;
			if (!hasSession) return send(401, { message: 'Unauthorized' });
			if (request.url === '/types/nodes.json') {
				return send(200, [{ name: 'n8n-nodes-base.gmail', displayName: 'Gmail', properties: [] }]);
			}
			if (request.url === '/types/credentials.json') return send(200, []);
			send(404, {});
		});
		servers.push(server);
		await new Promise((ready) => server.listen(0, '127.0.0.1', ready));

		return `http://127.0.0.1:${server.address().port}`;
	}

	function captureStderr() {
		let text = '';
		return {
			stderr: { write: (chunk) => (text += chunk) },
			read: () => text,
		};
	}

	function instanceArgv(host, outputDir) {
		return ['--host', host, '--email', 'owner@example.com', '--output', outputDir];
	}

	it('signs in, fetches the type files and writes the node file', async () => {
		const host = await startInstance();
		const outputDir = join(createDirectory(), 'de');
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(`${host}/`, outputDir),
			env: { N8N_PASSWORD: 'secret' },
			...io,
		});

		assert.equal(code, 0, io.read());
		assert.ok(existsSync(join(outputDir, 'nodes', 'n8n-nodes-base.gmail.json')));
	});

	it('sends the MFA code from N8N_MFA_CODE with the sign-in', async () => {
		const host = await startInstance({ mfaCode: '123456' });
		const outputDir = join(createDirectory(), 'de');
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(host, outputDir),
			env: { N8N_PASSWORD: 'secret', N8N_MFA_CODE: '123456' },
			...io,
		});

		assert.equal(code, 0, io.read());
	});

	it('returns 1 and writes no file when the sign-in fails', async () => {
		const host = await startInstance();
		const outputDir = join(createDirectory(), 'de');
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(host, outputDir),
			env: { N8N_PASSWORD: 'wrong' },
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /Cannot sign in to .*HTTP 401\. Wrong username or password\./);
		assert.equal(existsSync(outputDir), false);
	});

	it('returns 1 when the instance cannot be reached', async () => {
		const host = await startInstance();
		await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(host, join(createDirectory(), 'de')),
			env: { N8N_PASSWORD: 'secret' },
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /Cannot reach .*\/rest\/login/);
	});

	it('returns 1 when N8N_PASSWORD is not set', async () => {
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv('http://127.0.0.1:1', join(createDirectory(), 'de')),
			env: {},
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /^Set the environment variable N8N_PASSWORD\./);
	});

	it('returns 1 with the usage text when files and an instance are both given', async () => {
		const directory = createDirectory();
		const io = captureStderr();

		const code = await run({
			argv: [
				...instanceArgv('http://127.0.0.1:1', join(directory, 'de')),
				'--nodes',
				'nodes.json',
				'--credentials',
				'credentials.json',
			],
			env: { N8N_PASSWORD: 'secret' },
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /^Usage: node /);
	});
});
