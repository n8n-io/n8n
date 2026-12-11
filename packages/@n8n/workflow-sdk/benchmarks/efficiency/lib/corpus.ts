import AdmZip from 'adm-zip';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { TEMPLATES_ZIP } from './paths';
import type { NodeJSON, WorkflowJSON } from '../../../src/types/base';

export const CORPUS_FILE = path.resolve(__dirname, '..', 'corpus.json');

const STICKY_NOTE = 'n8n-nodes-base.stickyNote';
const MIN_NODES = 3;
const MAX_NODES = 20;
export const CORPUS_SIZE = 100;

export interface CorpusWorkflow {
	id: string;
	workflow: WorkflowJSON;
}

export interface NodeRequest {
	nodeId: string;
	version: string;
	resource?: string;
	operation?: string;
	mode?: string;
}

function literal(value: unknown): string | undefined {
	return typeof value === 'string' && !value.startsWith('=') ? value : undefined;
}

/** The lookup an agent makes for a node: its type, version and discriminators. */
export function nodeRequestFor(node: NodeJSON): NodeRequest {
	const parameters = node.parameters ?? {};
	return {
		nodeId: node.type,
		version: String(node.typeVersion),
		resource: literal(parameters.resource),
		operation: literal(parameters.operation),
		mode: literal(parameters.mode),
	};
}

export function requestKey(request: NodeRequest): string {
	return [
		request.nodeId,
		request.version,
		request.resource ?? '',
		request.operation ?? '',
		request.mode ?? '',
	].join('|');
}

/**
 * Reduce a saved template to what an agent writes for a new workflow.
 * An agent does not write sticky notes, positions, node ids, or pinned data.
 */
export function toAuthoredWorkflow(raw: WorkflowJSON): WorkflowJSON {
	const nodes = raw.nodes
		.filter((node) => node.type !== STICKY_NOTE)
		.map((node) => {
			const { id: _id, position: _position, webhookId: _webhookId, ...rest } = node;
			return {
				...rest,
				parameters: toAuthoredParameters(rest.parameters),
				position: [0, 0],
			} as NodeJSON;
		});
	return { name: raw.name, nodes, connections: raw.connections };
}

/**
 * The editor writes a UUID into each filter condition and each Set assignment.
 * An agent does not write UUIDs: it leaves a condition id out, and it names an
 * assignment id after the field. Both arms get the same treatment.
 */
function toAuthoredParameters(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(toAuthoredParameters);
	if (value === null || typeof value !== 'object') return value;
	const record = value as Record<string, unknown>;
	const isUuid = typeof record.id === 'string' && UUID.test(record.id);
	const result: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(record)) {
		if (key === 'id' && isUuid) {
			if ('operator' in record) continue;
			if (typeof record.name === 'string' && 'value' in record) {
				result.id = record.name;
				continue;
			}
		}
		result[key] = toAuthoredParameters(entry);
	}
	return result;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readTemplates(): Array<{ id: number; raw: WorkflowJSON }> {
	const zip = new AdmZip(TEMPLATES_ZIP);
	const templates: Array<{ id: number; raw: WorkflowJSON }> = [];
	for (const entry of zip.getEntries()) {
		const match = /^(\d+)\.json$/.exec(entry.entryName);
		if (!match) continue;
		templates.push({
			id: Number(match[1]),
			raw: JSON.parse(entry.getData().toString('utf8')) as WorkflowJSON,
		});
	}
	return templates.sort((a, b) => a.id - b.id);
}

/**
 * Choose the corpus: the first templates, by id, that have 3 to 20 nodes and
 * that pass `accept`. The ids go to `corpus.json`, so later runs use the same set.
 */
export function selectCorpus(accept: (workflow: WorkflowJSON) => boolean): string[] {
	const ids: string[] = [];
	for (const { id, raw } of readTemplates()) {
		if (!Array.isArray(raw.nodes)) continue;
		const workflow = toAuthoredWorkflow(raw);
		if (workflow.nodes.length < MIN_NODES || workflow.nodes.length > MAX_NODES) continue;
		if (!accept(workflow)) continue;
		ids.push(String(id));
		if (ids.length === CORPUS_SIZE) break;
	}
	return ids;
}

export function loadCorpus(): CorpusWorkflow[] {
	const ids = new Set(JSON.parse(fs.readFileSync(CORPUS_FILE, 'utf8')) as string[]);
	return readTemplates()
		.filter(({ id }) => ids.has(String(id)))
		.map(({ id, raw }) => ({ id: String(id), workflow: toAuthoredWorkflow(raw) }));
}
