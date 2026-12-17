import { SortedKeys } from '../../core/store';
import {
	CapacityExceededError,
	type ProviderDefinition,
	type ServiceContext,
	type ServiceDefinition,
} from '../../index';

interface Note {
	id: string;
	text: string;
	at: number;
}

function isNote(value: unknown): value is Note {
	return typeof value === 'object' && value !== null && 'id' in value && 'at' in value;
}

/**
 * A small service for tests. `POST /notes` adds a note, `DELETE /notes/<id>` deletes one, and
 * each call answers with the IDs of the notes, read from an index. Each tenant starts with two
 * shared notes. The store names of the service start with its slug.
 */
export function notesService(slug = 'notes'): ServiceDefinition {
	const kind = `${slug}.note`;
	// The notes in write order, and the number of notes of each author.
	const byOrder = (context: ServiceContext) =>
		context.store.index(`${slug}.byOrder`, () => new SortedKeys());
	const byAuthor = (context: ServiceContext) =>
		context.store.index(`${slug}.byAuthor`, () => new Map<string, number>());
	return {
		slug,
		hosts: [`${slug}.example.com`],
		tokenPrefix: 'nt-',
		seedRecords: () => [
			[kind, 'welcome', { id: 'welcome', text: 'hello', at: 0 }],
			[kind, 'tips', { id: 'tips', text: 'write things down', at: 0 }],
		],
		mintCredential: (_context, token, secret) => ({ service: slug, token, signing_secret: secret }),
		handle: (context, request) => {
			const id = request.path.split('/')[2];
			if (request.method === 'POST') {
				const seq = context.nextSeq();
				const note: Note = { id: `n${seq}`, text: request.rawBody, at: seq };
				if (!context.store.put(kind, note.id, { ...note })) throw new CapacityExceededError();
				byOrder(context).add(note.id, note.at);
				const author = request.headers['x-author'] ?? 'anonymous';
				byAuthor(context).set(author, (byAuthor(context).get(author) ?? 0) + 1);
				context.recordChange('note.created', { type: 'note', id: note.id });
			} else if (request.method === 'DELETE' && id) {
				const note = context.store.get(kind, id);
				context.store.delete(kind, id);
				if (isNote(note)) byOrder(context).remove(note.id, note.at);
			}
			const order = byOrder(context);
			const ids = Array.from({ length: order.length }, (_, at) => order.keyAt(at));
			return {
				response: { statusCode: 200, headers: {}, body: { ok: true, ids } },
				eventType: `note.${request.method.toLowerCase()}`,
				ok: true,
			};
		},
		replyWithoutTenant: () => ({ statusCode: 401, headers: {}, body: { error: 'unknown_tenant' } }),
		stateView: (context) => ({
			notes: context.store.list(kind),
			authors: Object.fromEntries(byAuthor(context)),
		}),
	};
}

/** A provider with the one service `notesService(id)`. */
export function notesProvider(id = 'notes', version = 1): ProviderDefinition {
	return {
		id,
		title: id,
		version,
		services: [
			{
				slug: id,
				hosts: [`${id}.example.com`],
				auth: { header: 'authorization', prefix: 'Bearer ' },
			},
		],
		storeNamespaces: [id],
		n8n: { nodeTypes: {}, credentialTypes: {} },
		load: async () => ({ [id]: notesService(id) }),
	};
}
