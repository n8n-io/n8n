import type { SuccessStatus } from '@n8n/decorators';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';

import { sendStreamToResponse } from '@/response-helper';

const CHUNK_SIZE = 64 * 1024;
const CIRCULAR_REFERENCE = JSON.stringify('[Circular Reference]');
const SKIPPED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

type OpenArray = { kind: 'array'; value: unknown[]; nextIndex: number };
type OpenObject = {
	kind: 'object';
	value: Record<string, unknown>;
	keys: string[];
	nextIndex: number;
	hasEntries: boolean;
};
type OpenContainer = OpenArray | OpenObject;

const hasToJSON = (value: object): value is { toJSON: () => unknown } =>
	'toJSON' in value && typeof value.toJSON === 'function';

const toJsonValue = (value: unknown): unknown =>
	typeof value === 'object' && value !== null && hasToJSON(value) ? value.toJSON() : value;

const isOmitted = (value: unknown) =>
	value === undefined || typeof value === 'function' || typeof value === 'symbol';

class JsonChunkWriter {
	private readonly open: OpenContainer[] = [];

	private readonly ancestors = new Set<object>();

	private chunk = '';

	constructor(root: unknown) {
		this.writeValue(toJsonValue(root));
	}

	get finished() {
		return this.open.length === 0 && this.chunk === '';
	}

	nextChunk(size: number): string {
		while (this.open.length > 0 && this.chunk.length < size) {
			const container = this.open[this.open.length - 1];
			const wrote =
				container.kind === 'array' ? this.writeNextItem(container) : this.writeNextEntry(container);
			if (!wrote) this.close(container);
		}
		const chunk = this.chunk;
		this.chunk = '';
		return chunk;
	}

	private writeNextItem(array: OpenArray) {
		if (array.nextIndex === array.value.length) return false;
		if (array.nextIndex > 0) this.chunk += ',';
		this.writeValue(toJsonValue(array.value[array.nextIndex++]));
		return true;
	}

	private writeNextEntry(object: OpenObject) {
		while (object.nextIndex < object.keys.length) {
			const key = object.keys[object.nextIndex++];
			const value = toJsonValue(object.value[key]);
			if (isOmitted(value)) continue;
			this.chunk += `${object.hasEntries ? ',' : ''}${JSON.stringify(key)}:`;
			object.hasEntries = true;
			this.writeValue(value);
			return true;
		}
		return false;
	}

	private writeValue(value: unknown) {
		if (typeof value !== 'object' || value === null) {
			this.chunk += isOmitted(value) ? 'null' : JSON.stringify(value);
			return;
		}

		if (this.ancestors.has(value)) {
			this.chunk += CIRCULAR_REFERENCE;
			return;
		}

		this.ancestors.add(value);

		if (Array.isArray(value)) {
			this.chunk += '[';
			this.open.push({ kind: 'array', value, nextIndex: 0 });
			return;
		}

		const object = value as Record<string, unknown>;
		const keys: string[] = [];
		for (const key in object) {
			if (!SKIPPED_KEYS.has(key)) keys.push(key);
		}
		this.chunk += '{';
		this.open.push({ kind: 'object', value: object, keys, nextIndex: 0, hasEntries: false });
	}

	private close(container: OpenContainer) {
		this.chunk += container.kind === 'array' ? ']' : '}';
		this.ancestors.delete(container.value);
		this.open.pop();
	}
}

export async function* serializeJson(value: unknown, chunkSize = CHUNK_SIZE) {
	const writer = new JsonChunkWriter(value);
	while (!writer.finished) {
		yield writer.nextChunk(chunkSize);
		await setImmediate();
	}
}

export async function sendJsonStreamResponse(
	res: Response,
	successStatus: SuccessStatus,
	body: unknown,
): Promise<void> {
	await sendStreamToResponse(res, Readable.from(serializeJson(body)), () => {
		res.status(successStatus).setHeader('Content-Type', 'application/json; charset=utf-8');
	});
}
