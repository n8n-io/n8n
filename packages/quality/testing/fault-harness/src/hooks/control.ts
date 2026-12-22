import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Container } from '../process';
import { waitForLog } from '../process';

export const HOOK_DIR = '/tmp/fault-harness-hooks';
const LOG_TAG = '[fault-harness]';

/** NODE_OPTIONS that loads the hook preload without a file mount, as a base64 data URL. */
export function preloadNodeOptions(): string {
	const source = readFileSync(join(__dirname, 'preload.js')).toString('base64');
	return `--expose-gc --import=data:text/javascript;base64,${source}`;
}

interface HookLogLine {
	/** Time the preload logged the line, in ms since the epoch. */
	at: number;
	event: string;
	point: string;
	detail: Record<string, unknown>;
}

/** Parses one preload log line, or returns undefined for any other line. */
export function parseHookLine(line: string): HookLogLine | undefined {
	const start = line.indexOf(`${LOG_TAG} `);
	if (start === -1) return undefined;
	const match = /^(\S+) pid=\d+ (?:seq=\d+ )?(\S+) (\S+)(?: (.*))?$/.exec(
		line.slice(start + LOG_TAG.length + 1).trim(),
	);
	if (!match) return undefined;
	const [, iso, event, point, json] = match;
	let detail: Record<string, unknown> = {};
	try {
		if (json) detail = JSON.parse(json) as Record<string, unknown>;
	} catch {}
	return { at: Date.parse(iso), event, point, detail };
}

export const hitBetween = (log: string, point: string, fromMs: number, toMs: number) =>
	log
		.split('\n')
		.map(parseHookLine)
		.some(
			(line) =>
				line?.event === 'hit' && line.point === point && line.at >= fromMs && line.at <= toMs,
		);

export interface HookHit {
	container: Container;
	detail: Record<string, unknown>;
	hitAt: number;
}

async function writeInContainer(container: Container, file: string, content: string) {
	const script = `require('fs').mkdirSync(${JSON.stringify(HOOK_DIR)},{recursive:true});require('fs').writeFileSync(${JSON.stringify(file)},${JSON.stringify(content)})`;
	const result = await container.exec(['node', '-e', script]);
	return result.exitCode === 0;
}

async function removeInContainer(container: Container, file: string) {
	const script = `require('fs').rmSync(${JSON.stringify(file)},{force:true})`;
	return (await container.exec(['node', '-e', script])).exitCode === 0;
}

/**
 * Control for one declared hook point. The channel is a file per point inside
 * the container: `.arm` enables it, the preload logs each hit and polls for `.release`.
 */
export function hook(containers: Container[], point: string, returnedHits = new Set<string>()) {
	const path = (kind: string) => `${HOOK_DIR}/${point}.${kind}`;
	const releaseFile = () =>
		`${path('release')}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	const hitKey = (container: Container, line: string) => `${container.getId()} ${line}`;
	return {
		async arm(only?: Container[]) {
			await Promise.all(
				(only ?? containers).map(async (c) => {
					if (!(await writeInContainer(c, path('arm'), '1')))
						throw new Error(`hook ${point}: arm failed in ${c.getName()}`);
				}),
			);
		},
		/** Removes the arm in every container but `except`; with `release`, also frees a call paused there. */
		async disarm(except?: Container, { release = false }: { release?: boolean } = {}) {
			await Promise.all(
				containers
					.filter((c) => c !== except)
					.map(async (c) => {
						if (!(await removeInContainer(c, path('arm'))))
							throw new Error(`hook ${point}: disarm failed in ${c.getName()}`);
						if (release && !(await writeInContainer(c, releaseFile(), String(Date.now()))))
							throw new Error(`hook ${point}: release failed in ${c.getName()}`);
					}),
			);
		},
		/** Returns each hit once, so a second wait never gets the hit that the first one returned. */
		async waitHit(timeoutMs: number, abort?: AbortSignal): Promise<HookHit> {
			const { container, line, at } = await waitForLog(
				containers,
				` hit ${point} `,
				timeoutMs,
				abort,
				(c, text) => returnedHits.has(hitKey(c, text)),
			);
			returnedHits.add(hitKey(container, line));
			return { container, detail: parseHookLine(line)?.detail ?? {}, hitAt: at };
		},
		/** Returns the exec round trip, or undefined when the container is gone. */
		async release(container: Container): Promise<number | undefined> {
			const started = Date.now();
			try {
				const ok = await writeInContainer(container, releaseFile(), String(started));
				return ok ? Date.now() - started : undefined;
			} catch {
				return undefined;
			}
		},
	};
}
