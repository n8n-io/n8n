import { startServer } from '@n8n/backend-network/testing';
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';

interface StoredVolume {
	digest: string;
	name: string;
	bytes: number;
}

export interface FakeVolumeServiceOptions {
	publisherKey: string;
	/** The status and reason of every answer, in place of the routes. */
	failure?: { status: number; reason: string };
	/** The status and reason of the answer to every upload. */
	uploadFailure?: { status: number; reason: string };
}

function toWire({ digest, name, bytes }: StoredVolume) {
	return {
		digest,
		name,
		bytes,
		tar: { entries: 1, content_bytes: bytes, decompressed_bytes: bytes },
		published_at: 1,
	};
}

function sendError(res: ServerResponse, status: number, reason: string) {
	send(res, status, { error: reason, reason });
}

function send(res: ServerResponse, status: number, body: unknown) {
	res.writeHead(status, { 'Content-Type': 'application/json' });
	res.end(JSON.stringify(body));
}

/** A sandbox service that has only the shared volume routes, with one name for each volume. */
export async function startFakeVolumeService(options: FakeVolumeServiceOptions) {
	const volumes: StoredVolume[] = [];
	const uploads: Array<{ digest: string; name: string; contentLength: string | undefined }> = [];

	async function publish(req: IncomingMessage, res: ServerResponse, digest: string, name: string) {
		const body = await buffer(req);
		uploads.push({ digest, name, contentLength: req.headers['content-length'] });
		if (`sha256:${createHash('sha256').update(body).digest('hex')}` !== digest) {
			sendError(res, 400, 'digest_mismatch');
		} else if (volumes.some((volume) => volume.digest === digest)) {
			send(res, 200, toWire(volumes.find((volume) => volume.digest === digest)!));
		} else if (volumes.some((volume) => volume.name === name)) {
			sendError(res, 409, 'name_taken');
		} else {
			const volume = { digest, name, bytes: body.length };
			volumes.push(volume);
			send(res, 201, toWire(volume));
		}
	}

	function route(req: IncomingMessage, res: ServerResponse) {
		const url = new URL(req.url ?? '', 'http://service');
		const digest = url.pathname.replace('/shared-volumes/', '');
		const name = url.searchParams.get('name') ?? '';

		if (req.headers['x-api-key'] !== options.publisherKey) {
			sendError(res, 403, 'forbidden');
		} else if (options.failure) {
			sendError(res, options.failure.status, options.failure.reason);
		} else if (req.method === 'PUT' && options.uploadFailure) {
			req.resume();
			uploads.push({ digest, name, contentLength: req.headers['content-length'] });
			sendError(res, options.uploadFailure.status, options.uploadFailure.reason);
		} else if (req.method === 'PUT') {
			void publish(req, res, digest, name);
		} else if (url.pathname === '/shared-volumes') {
			send(res, 200, volumes.filter((volume) => volume.name === name).map(toWire));
		} else {
			const volume = volumes.find((candidate) => candidate.digest === digest);
			send(res, volume ? 200 : 404, volume ? toWire(volume) : { error: 'not_found' });
		}
	}

	const server = await startServer(route);
	return { url: server.url, close: server.close, volumes, uploads };
}
