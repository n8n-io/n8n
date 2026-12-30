import { notImplemented, type ServiceDefinition, type ServiceReply } from '../../../core/service';
import type { ProviderDefinition } from '../../../core/provider';
import { CapacityExceededError } from '../../../core/tenant';
import type { GymResponse } from '../../../core/types';
import type { AllowedDifference, ConformanceCase, ProviderConformance } from '../../conformance';

/**
 * A small provider that the conformance test runs in CI, with its own golden file. It shows the
 * shape of a real provider: a seed, a token check, reads, a write, an error and a gap.
 */

const HOST = 'notes.example.test';
const JSON_TYPE = { 'content-type': 'application/json' };

const reply = (statusCode: number, body: unknown): ServiceReply => ({
	response: { statusCode, headers: JSON_TYPE, body },
	eventType: 'note.request',
	ok: statusCode < 400,
});

const invalidAuth = (): GymResponse => ({
	statusCode: 401,
	headers: JSON_TYPE,
	body: { ok: false, error: 'invalid_auth' },
});

export const notesService: ServiceDefinition = {
	slug: 'notes',
	hosts: [HOST],
	tokenPrefix: 'nt-',
	seedRecords: () => [
		['notes.note', 'welcome', { id: 'welcome', text: 'hello', created: '2026-01-01T00:00:00Z' }],
	],
	mintCredential: (_context, token, secret) => ({
		service: 'notes',
		token,
		signing_secret: secret,
	}),
	handle: (context, request) => {
		const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
		if (!context.ownsToken('notes', token)) {
			return { response: invalidAuth(), eventType: 'note.request', ok: false };
		}
		if (request.path === '/v1/notes' && request.method === 'GET') {
			return reply(200, { ok: true, notes: context.store.list('notes.note'), next_cursor: '' });
		}
		if (request.path === '/v1/notes' && request.method === 'POST') {
			const note = {
				id: `n-${context.nextSeq()}`,
				text: typeof request.fields?.text === 'string' ? request.fields.text : '',
				created: new Date(context.now()).toISOString(),
			};
			if (!context.store.put('notes.note', note.id, note)) throw new CapacityExceededError();
			context.recordChange('note.created', { type: 'note', id: note.id });
			return reply(201, { ok: true, note });
		}
		if (request.path === '/v1/stats' && request.method === 'GET') {
			return reply(200, { ok: true, count: context.store.list('notes.note').length });
		}
		const match = /^\/v1\/notes\/([\w-]+)$/.exec(request.path);
		if (match && request.method === 'GET') {
			const note = context.store.get('notes.note', match[1]);
			return note ? reply(200, { ok: true, note }) : reply(404, { ok: false, error: 'not_found' });
		}
		return notImplemented('Notes', `does not serve ${request.method} ${request.path}`);
	},
	replyWithoutTenant: invalidAuth,
	stateView: (context) => ({ notes: context.store.list('notes.note') }),
};

export const notesProvider: ProviderDefinition = {
	id: 'notes',
	title: 'Notes',
	version: 1,
	services: [
		{ slug: 'notes', hosts: [HOST], auth: { header: 'authorization', prefix: 'Bearer ' } },
	],
	storeNamespaces: ['notes'],
	n8n: { nodeTypes: {}, credentialTypes: {} },
	load: async () => ({ notes: notesService }),
};

const NOTES = `https://${HOST}/v1/notes`;

export const NOTES_CASES: ConformanceCase[] = [
	{ name: 'notes.list', service: 'notes', method: 'GET', url: NOTES },
	{
		name: 'notes.create',
		service: 'notes',
		method: 'POST',
		url: NOTES,
		headers: { 'content-type': 'application/json' },
		body: { text: 'buy milk' },
		keep: (body, memo) => {
			memo.noteId = (body as { note?: { id?: string } } | undefined)?.note?.id;
		},
		mask: [/^body\.note\.id$/],
	},
	{
		name: 'notes.get',
		service: 'notes',
		method: 'GET',
		url: ({ memo }) => `${NOTES}/${String(memo.noteId)}`,
		mask: [/^body\.note\.id$/],
	},
	{ name: 'notes.get-missing', service: 'notes', method: 'GET', url: `${NOTES}/nope` },
	{ name: 'notes.list-no-auth', service: 'notes', method: 'GET', url: NOTES, noAuth: true },
	{ name: 'notes.search', service: 'notes', method: 'GET', url: `${NOTES}/search/x` },
	{ name: 'notes.stats', service: 'notes', method: 'GET', url: `https://${HOST}/v1/stats` },
];

export const NOTES_ALLOWED: AllowedDifference[] = [
	{
		calls: ['notes.stats'],
		path: /^body\.storageBytes$/,
		reason: 'The fixture does not count the bytes of the notes.',
	},
];

export const NOTES_CONFORMANCE: ProviderConformance = {
	services: ['notes'],
	cases: NOTES_CASES,
	allowed: NOTES_ALLOWED,
};
