import { clientMetadata } from '../client-metadata';

describe('clientMetadata', () => {
	it('reports the legacy initialize request without carrying its identity into tools/list', () => {
		expect(
			clientMetadata({
				protocolVersion: '2025-06-18',
				clientInfo: { name: 'Claude Code', version: 'private' },
				capabilities: {},
				_meta: { progressToken: 'private' },
			}),
		).toStrictEqual({
			client_brand: 'claude',
			client_type: 'cli',
			protocol_version: '2025-06-18',
			client_capabilities: [],
		});
		expect(clientMetadata({ cursor: 'private' })).toStrictEqual({
			client_brand: null,
			client_type: null,
		});
	});

	it('uses only the request envelope for modern discovery and reports known capability paths', () => {
		expect(
			clientMetadata({
				_meta: {
					'io.modelcontextprotocol/protocolVersion': '2026-07-28',
					'io.modelcontextprotocol/clientInfo': { name: 'Cursor (private)', version: 'private' },
					'io.modelcontextprotocol/clientCapabilities': {
						sampling: { tools: {}, context: {}, private: {} },
						roots: { listChanged: true },
						elicitation: { form: {}, url: {} },
						extensions: { 'private/extension': {} },
						experimental: { private: {} },
						tasks: {},
						private: {},
					},
				},
				protocolVersion: '2025-11-25',
				clientInfo: { name: 'Claude' },
				capabilities: {},
			}),
		).toStrictEqual({
			client_brand: 'cursor',
			client_type: 'ide',
			protocol_version: '2026-07-28',
			client_capabilities: [
				'elicitation',
				'elicitation.form',
				'elicitation.url',
				'experimental',
				'extensions',
				'roots',
				'roots.listChanged',
				'sampling',
				'sampling.context',
				'sampling.tools',
			],
		});
	});

	it('counts repeated actions without response keys, input values or request state', () => {
		expect(
			clientMetadata({
				name: 'private',
				arguments: { inputResponses: { private: { action: 'private' } } },
				requestState: 'private',
				inputResponses: {
					first: { action: 'accept', content: { name: 'private' } },
					second: { action: 'decline' },
					third: { action: 'cancel' },
					fourth: { action: 'accept' },
					other: { action: 'private' },
					invalid: null,
				},
			}),
		).toStrictEqual({
			client_brand: null,
			client_type: null,
			input_actions: ['accept', 'accept', 'cancel', 'decline'],
		});
	});

	it('does not infer missing modern client info from legacy fields, headers or tool arguments', () => {
		expect(
			clientMetadata({
				_meta: {
					'io.modelcontextprotocol/protocolVersion': '2026-07-28',
					'io.modelcontextprotocol/clientCapabilities': {},
					userAgent: 'Codex',
					conversationId: 'private',
				},
				clientInfo: { name: 'Cursor' },
				arguments: { inputResponses: { private: { action: 'accept' } } },
			}),
		).toStrictEqual({
			client_brand: null,
			client_type: null,
			protocol_version: '2026-07-28',
			client_capabilities: [],
		});
	});

	it('keeps legacy task support but skips disabled or malformed nested capabilities', () => {
		const metadata = clientMetadata({
			protocolVersion: '2025-11-25',
			capabilities: {
				tasks: {},
				roots: { listChanged: false },
				elicitation: { form: [], url: false },
				sampling: { tools: 'private' },
			},
		});

		expect(metadata.client_capabilities).toEqual(['elicitation', 'roots', 'sampling', 'tasks']);
	});

	it.each([
		undefined,
		null,
		[],
		{ clientInfo: { name: ['Cursor'] }, protocolVersion: 'private', capabilities: [] },
		{ clientInfo: { name: 'private' }, protocolVersion: '2099-01-01', inputResponses: [] },
		{ _meta: { 'io.modelcontextprotocol/clientCapabilities': false } },
		{ inputResponses: { private: { method: 'private', result: {}, action: 'accept' } } },
	])('omits unknown or malformed fields for %j', (params) => {
		expect(clientMetadata(params)).toStrictEqual({ client_brand: null, client_type: null });
	});
});
