#!/usr/bin/env node
/**
 * Pushes the Zig AI Gym (`@n8n/ai-gym`, `zig`) and the TypeScript AI Gym (`@n8n/ai-gym-ts`,
 * `ts` in this thread and `tsw` in a worker thread) to their limits, with the same calls and
 * with capacities raised so that no preset limit stops a Gym first:
 *
 * - `burst`: N chats open, all chats call at the same instant, for some rounds.
 * - `throughput`: chats arrive and call with a think time between turns. The offered rate goes
 *   up until the p99 call latency or the event-loop delay passes its threshold.
 * - `worlds`: one chat with a large world (Slack messages, sheet rows, Linear issues): call
 *   latency, memory, and the save and restore of the world through Redis in Docker.
 * - `soak`: a steady realistic load for many minutes.
 * - `container`: `throughput` in a Linux container with a memory limit.
 * - `fair1000`: a 1,000-chat burst, Zig with its default and with raised capacities, and TS.
 *
 * Each Gym runs in a child process of its own, one child for each measure and level. Each child
 * records the native addons that it opens. The parent writes the raw results as JSON to
 * `<--data, default: the temp folder>/ai-gym-scale-push/<run>.json`. The summary of the results
 * is `ai-gym-scale-push.results.md`.
 *
 * Build `@n8n/ai-gym-ts` first. Run from `packages/cli`:
 *   node scripts/ai-gym-scale-push.mjs --run=burst|throughput|worlds|soak|container|fair1000
 *     [--backends=zig,ts,tsw] [--levels=...] [--rates=...] [--minutes=30] [--rate-zig=...]
 *     [--name=<file name of the raw results, for burst, throughput and container>] [--data=<dir>]
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { monitorEventLoopDelay, PerformanceObserver, performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const CLI_DIR = dirname(dirname(SELF));
const ROOT = join(CLI_DIR, '..', '..');
const require = createRequire(join(CLI_DIR, 'package.json'));
const flag = (name, fallback) =>
	process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const DATA_DIR = flag('data', join(os.tmpdir(), 'ai-gym-scale-push'));
const list = (value) => value.split(',').filter(Boolean);

const MB = 1024 * 1024;
const GENERAL = 'C01GENERAL1';
const REDIS_IMAGE = 'redis:7-alpine';
const NODE_IMAGE = `node:${process.versions.node.split('.')[0]}-bookworm-slim`;
const ZIG_VERSION = '0.13.0';

// ---------------------------------------------------------------------------------------------
// Settings of each Gym
// ---------------------------------------------------------------------------------------------

/**
 * The memory limit of the container in MB, or 0 on the host. The capacities and the heap
 * cap follow it, so that memory and not a preset limit stops a Gym.
 */
const MEMORY_MB = Number(flag('mem-mb', '0'));

/** The V8 heap cap of each child, for both Gyms: 16 GiB on the host, 75 % of a container. */
const HEAP_MB = MEMORY_MB > 0 ? Math.floor(MEMORY_MB * 0.75) : 16_384;

/**
 * The capacities of the Zig Gym. Its defaults are 4,096 tenants, 16 worlds, 65,536 records and
 * 131,072 blocks of 256 bytes (32 MiB), shared by all tenants. The Gym reserves its tables when
 * it starts (about 1 byte of RSS for each block, half a byte for each record, and more for each
 * tenant slot), so each child sizes them to what it opens: 1.5 tenant slots, 300 records and 600
 * blocks for each chat, which is about 8 times what a chat of these runs uses. A large world
 * gets 16M records and 32M blocks. In a container the pool covers the memory limit, so it never
 * runs out before memory does.
 */
function zigCapacity() {
	if (flag('zig-capacity', 'raised') === 'default') return {};
	const chats = Number(flag('chats', '0')) || Math.round(Number(flag('rate', '0')) / CHAT_RATE);
	const tenants = Math.min(2_000_000, Math.max(4_096, Math.ceil(chats * 1.5)));
	if (flag('child') === 'world') {
		return { maxTenants: 4_096, maxRecords: 16_000_000, maxBlocks: 32_000_000, maxWorlds: 4_096 };
	}
	if (MEMORY_MB > 0) {
		const blocks = Math.floor((MEMORY_MB * MB) / 256);
		return { maxTenants: tenants, maxRecords: blocks, maxBlocks: blocks, maxWorlds: 4_096 };
	}
	return {
		maxTenants: tenants,
		maxRecords: Math.max(65_536, chats * 300),
		maxBlocks: Math.max(131_072, chats * 600),
		maxWorlds: 4_096,
	};
}

/** The limits of the TypeScript Gym: no byte budget, and room for a world of 1M messages. */
const TS_LIMITS = {
	maxTenants: 1_000_000,
	maxRecordsPerTenant: 10_000_000,
	maxBytesPerTenant: Number.POSITIVE_INFINITY,
	maxBytes: Number.POSITIVE_INFINITY,
};

/** The options of `PackagedAiGym`: nothing leaves the process. */
const ZIG_OPTIONS = {
	clock: 'wall',
	autoDeliverWebhooks: false,
	outboundFetch: async () => {
		throw new Error('The AI Gym does not send requests out of the process.');
	},
};

/**
 * The JavaScript wrapper of the Zig Gym does not pass `maxWorlds` to its addon, so the child
 * wraps the `create` of the addon. The package loads the addon with `require`, so both get the
 * same module object.
 */
function zigAddonPath(gymRequire) {
	return (
		process.env.AIGYM_ADDON_PATH ??
		gymRequire.resolve(`@n8n/ai-gym-${process.platform}-${process.arch}/aigym.node`)
	);
}

async function loadGym(backend) {
	if (backend === 'zig') {
		const entry = realpathSync(require.resolve('@n8n/ai-gym'));
		const gymRequire = createRequire(entry);
		const { maxWorlds, ...capacity } = zigCapacity();
		if (maxWorlds !== undefined) {
			const addon = gymRequire(zigAddonPath(gymRequire));
			if (!addon.__pushWrapped) {
				const create = addon.create;
				addon.create = (options) => create.call(addon, { ...options, maxWorlds });
				addon.__pushWrapped = true;
			}
		}
		const { Gym } = await import(pathToFileURL(entry).href);
		return await Gym.create({ ...ZIG_OPTIONS, ...capacity });
	}
	const gymTs = require('@n8n/ai-gym-ts');
	return backend === 'tsw'
		? await gymTs.createWorkerAiGym({ limits: TS_LIMITS, maxHeapMb: HEAP_MB, idleTimeoutMs: 0 })
		: await gymTs.createAiGym({ limits: TS_LIMITS });
}

// ---------------------------------------------------------------------------------------------
// Which Gym ran: each native addon that a child opens, and the native files that it has mapped.
// ---------------------------------------------------------------------------------------------

const openedAddons = [];
const dlopen = process.dlopen;
process.dlopen = function (module, filename, ...rest) {
	openedAddons.push(filename);
	return dlopen.call(this, module, filename, ...rest);
};
const ZIG_FILE = /aigym|ai-gym-(darwin|linux|win32|freebsd)/i;

function mappedNativeFiles() {
	let files = [];
	if (existsSync('/proc/self/maps')) {
		files = readFileSync('/proc/self/maps', 'utf8')
			.split('\n')
			.map((line) => line.split(/\s+/).slice(5).join(' '))
			.filter(Boolean);
	} else {
		const result = spawnSync('lsof', ['-p', String(process.pid), '-Fn'], { encoding: 'utf8' });
		files = (result.stdout ?? '')
			.split('\n')
			.filter((line) => line.startsWith('n'))
			.map((line) => line.slice(1));
	}
	return [...new Set(files.filter((file) => /\.node$/.test(file) || ZIG_FILE.test(file)))];
}

function nativeEvidence() {
	const mapped = mappedNativeFiles();
	return {
		addonsOpened: [...new Set(openedAddons)].map((file) => file.split('/').pop()),
		nativeMapped: mapped.map((file) => file.split('/').pop()),
		zigLoaded: openedAddons.some((f) => ZIG_FILE.test(f)) || mapped.some((f) => ZIG_FILE.test(f)),
	};
}

// ---------------------------------------------------------------------------------------------
// One test chat, and the call mix.
// ---------------------------------------------------------------------------------------------

const json = { 'content-type': 'application/json' };
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

class CallError extends Error {
	constructor(code) {
		super(code);
		this.code = code;
	}
}

/** A short, stable name for a failed reply: the service, the status and the error code. */
function replyCode(service, reply) {
	if (!reply) return `${service} no reply`;
	const body = reply.body;
	let code = '';
	if (body && typeof body === 'object') {
		const error = body.error;
		code =
			typeof error === 'string'
				? error
				: (error?.message ?? error?.status ?? body.errors?.[0]?.message ?? body.limit ?? '');
		if (body.limit) code = `${code} ${body.limit}`;
	} else if (typeof body === 'string') {
		code = body.slice(0, 60);
	}
	return `${service} ${reply.statusCode} ${String(code).trim()}`.trim();
}

function errorCode(error) {
	if (error instanceof CallError) return error.code;
	const message = error instanceof Error ? error.message : String(error);
	return message.replace(/chat-\d+|[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').slice(0, 120);
}

class Chat {
	static async open(gym, id) {
		const chat = new Chat(gym, await gym.createTenant({ id }));
		await chat.connect();
		return chat;
	}

	static async restore(gym, id, snapshot) {
		const chat = new Chat(gym, await gym.importTenant(snapshot, { id, tokens: 'remint' }));
		await chat.connect();
		return chat;
	}

	constructor(gym, tenant) {
		this.gym = gym;
		this.tenant = tenant;
		this.seq = 0;
	}

	async connect() {
		this.auth = {};
		this.handlers = {};
		for (const service of ['slack', 'linear', 'google-sheets']) {
			const credential = await this.tenant.mintCredential(service);
			const token = credential.token ?? credential.access_token;
			this.auth[service] = { authorization: `Bearer ${token}`, ...json };
			this.handlers[service] = this.tenant.requestHandler({ services: [service] });
		}
	}

	async call(service, method, url, body) {
		const reply = await this.handlers[service]({ method, url, headers: this.auth[service], body });
		if (!reply || reply.statusCode >= 400) throw new CallError(replyCode(service, reply));
		return reply.body;
	}

	async prepare() {
		const teams = await this.call('linear', 'POST', 'https://api.linear.app/graphql', {
			query: '{ teams { nodes { id } } }',
		});
		this.teamId = teams.data.teams.nodes[0].id;
		const created = await this.call('google-sheets', 'POST', SHEETS, {
			properties: { title: 'Budget' },
			sheets: [{ properties: { title: 'Sheet1' } }],
		});
		this.doc = created.spreadsheetId;
		await this.call(
			'google-sheets',
			'PUT',
			`${SHEETS}/${this.doc}/values/Sheet1!A1:C1?valueInputOption=RAW`,
			{ values: [['item', 'cost', 'ok']] },
		);
	}

	close() {
		return this.tenant.destroy();
	}
}

const MIX = [
	[
		'slack.post',
		2,
		(chat) =>
			chat.call('slack', 'POST', 'https://slack.com/api/chat.postMessage', {
				channel: GENERAL,
				text: `Update ${++chat.seq} of the release`,
			}),
	],
	[
		'slack.history',
		2,
		(chat) =>
			chat.call(
				'slack',
				'GET',
				`https://slack.com/api/conversations.history?channel=${GENERAL}&limit=20`,
			),
	],
	[
		'linear.create',
		1,
		(chat) =>
			chat.call('linear', 'POST', 'https://api.linear.app/graphql', {
				query:
					'mutation IssueCreate($title: String!, $teamId: String!) { issueCreate(input: { title: $title, teamId: $teamId }) { success issue { id identifier } } }',
				variables: { title: `Issue ${++chat.seq}`, teamId: chat.teamId },
			}),
	],
	[
		'linear.list',
		2,
		(chat) =>
			chat.call('linear', 'POST', 'https://mcp.linear.app/mcp', {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'list_issues', arguments: { team: 'ENG', limit: 20 } },
			}),
	],
	[
		'sheets.append',
		1,
		(chat) =>
			chat.call(
				'google-sheets',
				'POST',
				`${SHEETS}/${chat.doc}/values/Sheet1!A:C:append?valueInputOption=RAW`,
				{ values: [[`Item ${++chat.seq}`, chat.seq, true]] },
			),
	],
	[
		'sheets.read',
		2,
		(chat) => chat.call('google-sheets', 'GET', `${SHEETS}/${chat.doc}/values/Sheet1!A1:C20`),
	],
];
const WEIGHTED = MIX.flatMap(([name, weight, run]) =>
	Array.from({ length: weight }, () => [name, run]),
);
const pick = (chatIndex, round) => WEIGHTED[(chatIndex * 7 + round * 3) % WEIGHTED.length];

// ---------------------------------------------------------------------------------------------
// Measures
// ---------------------------------------------------------------------------------------------

/** A log histogram in milliseconds (1 % buckets from 1 µs): it allocates nothing per sample. */
class Histogram {
	static BASE = Math.log(1.01);

	constructor() {
		this.buckets = new Float64Array(2_200);
		this.count = 0;
		this.max = 0;
	}

	add(ms) {
		const us = Math.max(1, ms * 1000);
		this.buckets[Math.min(2_199, Math.floor(Math.log(us) / Histogram.BASE))]++;
		this.count++;
		if (ms > this.max) this.max = ms;
	}

	percentile(p) {
		if (this.count === 0) return 0;
		const target = (p / 100) * this.count;
		let seen = 0;
		for (let index = 0; index < this.buckets.length; index++) {
			seen += this.buckets[index];
			if (seen >= target) return Math.min(this.max, 1.01 ** (index + 1) / 1000);
		}
		return this.max;
	}

	summary() {
		return { n: this.count, p50: this.percentile(50), p99: this.percentile(99), max: this.max };
	}
}

function memory({ gc = true } = {}) {
	if (gc) {
		globalThis.gc?.();
		globalThis.gc?.();
	}
	const usage = process.memoryUsage();
	return { rss: usage.rss / MB, heap: usage.heapUsed / MB, external: usage.external / MB };
}

async function workerHeap(gym) {
	return typeof gym.workerHeapUsed === 'function' ? (await gym.workerHeapUsed()) / MB : 0;
}

/** The GC pauses and the event-loop delay of this thread, and the CPU time of the process. */
function observe() {
	let gcMs = 0;
	let gcCount = 0;
	const observer = new PerformanceObserver((items) => {
		for (const entry of items.getEntries()) {
			gcMs += entry.duration;
			gcCount++;
		}
	});
	observer.observe({ entryTypes: ['gc'] });
	const delay = monitorEventLoopDelay({ resolution: 1 });
	delay.enable();
	const cpu = process.cpuUsage();
	const start = performance.now();
	return async () => {
		const wallMs = performance.now() - start;
		const used = process.cpuUsage(cpu);
		delay.disable();
		await new Promise((resolve) => setTimeout(resolve, 50));
		observer.disconnect();
		return {
			wallMs,
			cpuMs: (used.user + used.system) / 1000,
			gcMs,
			gcCount,
			loopP99: delay.percentile(99) / 1e6,
			loopMax: delay.max / 1e6,
		};
	};
}

function countError(errors, error) {
	const code = errorCode(error);
	errors[code] = (errors[code] ?? 0) + 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------
// burst: N chats, all call at the same instant
// ---------------------------------------------------------------------------------------------

async function burstChild(backend, count, rounds, exportSample) {
	if (flag('redis')) require('ioredis');
	const before = memory();
	const gym = await loadGym(backend);
	const afterStart = memory();
	const chats = [];
	const openErrors = {};
	const openStart = performance.now();
	for (let n = 0; n < count; n++) {
		try {
			const chat = await Chat.open(gym, `chat-${n}`);
			await chat.prepare();
			chats.push(chat);
		} catch (error) {
			countError(openErrors, error);
		}
	}
	const openMs = performance.now() - openStart;
	// Optional warm-up rounds with the chats one after the other (`fair1000`).
	const preErrors = {};
	for (let round = 0; round < Number(flag('pre-rounds', '0')); round++) {
		for (const [index, chat] of chats.entries()) {
			try {
				await pick(index, rounds + round)[1](chat);
			} catch (error) {
				countError(preErrors, error);
			}
		}
	}
	const calls = new Histogram();
	const roundsHist = new Histogram();
	const errors = {};
	let failed = 0;
	const stop = observe();
	for (let round = 0; round < rounds; round++) {
		const roundStart = performance.now();
		await Promise.all(
			chats.map(async (chat, index) => {
				const [, call] = pick(index, round);
				const start = performance.now();
				try {
					await call(chat);
					calls.add(performance.now() - start);
				} catch (error) {
					failed++;
					countError(errors, error);
				}
			}),
		);
		roundsHist.add(performance.now() - roundStart);
		await new Promise((resolve) => setImmediate(resolve));
	}
	const run = await stop();
	const loaded = memory();
	const loadedWorkerHeap = await workerHeap(gym);
	const zigMemory = backend === 'zig' ? await gym.memory() : undefined;
	// The export and import that each turn of a test chat makes, on the first chats: the import
	// goes to a second Gym, as on another main.
	let exports;
	if (exportSample > 0) {
		exports = { ok: 0, failed: 0, errors: {} };
		const other = await loadGym(backend);
		for (const chat of chats.slice(0, exportSample)) {
			try {
				const snapshot = await chat.tenant.export();
				const restored = await Chat.restore(other, chat.tenant.id, snapshot);
				await restored.call(
					'slack',
					'GET',
					`https://slack.com/api/conversations.history?channel=${GENERAL}&limit=20`,
				);
				await restored.close();
				exports.ok++;
			} catch (error) {
				exports.failed++;
				countError(exports.errors, error);
			}
		}
		other.close();
		if (typeof other.whenStopped === 'function') await other.whenStopped();
	}
	for (const chat of chats) await chat.close();
	const closed = memory();
	gym.close();
	if (typeof gym.whenStopped === 'function') await gym.whenStopped();
	const total = calls.count + failed;
	return {
		backend,
		chats: count,
		opened: chats.length,
		openErrors,
		preErrors,
		openMs,
		rounds,
		calls: total,
		failed,
		failedPct: total > 0 ? (failed / total) * 100 : 0,
		errors,
		call: calls.summary(),
		round: roundsHist.summary(),
		...run,
		before,
		afterStart,
		loaded,
		loadedWorkerHeap,
		closed,
		zigMemory,
		exports,
	};
}

// ---------------------------------------------------------------------------------------------
// throughput: chats with think time between turns
// ---------------------------------------------------------------------------------------------

const CALLS_PER_TURN = 3;
const TURNS_PER_CHAT = 10;
const THINK_MIN_MS = 2_000;
const THINK_MAX_MS = 10_000;
/** Calls per second of one chat: 3 calls each 6 s on average. */
const CHAT_RATE = CALLS_PER_TURN / ((THINK_MIN_MS + THINK_MAX_MS) / 2 / 1000);
const think = () => THINK_MIN_MS + Math.random() * (THINK_MAX_MS - THINK_MIN_MS);

/**
 * Keeps `rate / CHAT_RATE` chats open. A chat waits a think time, makes a turn of 3 calls one
 * after the other, and after 10 turns closes; a new chat opens in its place at once. The first
 * chats start at a random time in the first 10 s, with 1 to 10 turns left, so that chats end
 * and open all the time from the start. A call's latency counts from the time it was due, so a
 * late timer (a busy event loop) shows in it.
 */
async function loadRun(gym, { rate, warmupS, measureS, onSample, sampleEveryS = 0 }) {
	const chatCount = Math.max(1, Math.round(rate / CHAT_RATE));
	let opened = 0;
	let recording = false;
	let stopping = false;
	const calls = new Histogram();
	const turns = new Histogram();
	const opens = new Histogram();
	const errors = {};
	const counters = { calls: 0, failed: 0, opens: 0, openFailed: 0 };
	/** The calls of the current sample window (soak). */
	const sample = { calls: new Histogram() };
	const running = new Set();

	async function openChat() {
		const start = performance.now();
		const chat = await Chat.open(gym, `chat-${opened++}`);
		await chat.prepare();
		if (recording) {
			opens.add(performance.now() - start);
			counters.opens++;
		}
		return chat;
	}

	async function slot(index, firstDelay, turnsLeft) {
		let due = performance.now() + firstDelay;
		let chat;
		let left = turnsLeft;
		let turn = 0;
		while (!stopping) {
			const wait = due - performance.now();
			if (wait > 0) await sleep(wait);
			if (stopping) break;
			// A busy event loop fires the timer late. A timer can also fire a little before its due
			// time on the clock of `performance`, which is no lateness.
			const woke = performance.now();
			let lateness = Math.max(0, woke - due);
			if (!chat) {
				try {
					chat = await openChat();
				} catch (error) {
					if (recording) {
						counters.openFailed++;
						countError(errors, error);
					}
					due = performance.now() + think();
					continue;
				}
			}
			const turnLateness = lateness;
			for (let k = 0; k < CALLS_PER_TURN; k++) {
				const [, call] = pick(index, turn * CALLS_PER_TURN + k);
				const start = performance.now();
				try {
					await call(chat);
					if (recording) {
						// The first call of a turn waited for the timer too.
						const ms = performance.now() - start + lateness;
						calls.add(ms);
						sample.calls.add(ms);
						counters.calls++;
					}
				} catch (error) {
					if (recording) {
						counters.failed++;
						countError(errors, error);
					}
				}
				lateness = 0;
			}
			// A turn includes the open of its chat when it is the first turn.
			if (recording) turns.add(performance.now() - woke + turnLateness);
			turn++;
			if (--left <= 0) {
				const old = chat;
				chat = undefined;
				left = TURNS_PER_CHAT;
				try {
					await old.close();
				} catch (error) {
					countError(errors, error);
				}
				// The next chat opens with the first message of its user, after a think time.
				due = performance.now() + think();
			} else {
				due += think();
			}
		}
		if (chat) await chat.close().catch(() => {});
	}

	for (let index = 0; index < chatCount; index++) {
		running.add(
			slot(index, Math.random() * 10_000, 1 + Math.floor(Math.random() * TURNS_PER_CHAT)),
		);
	}
	await sleep(warmupS * 1000);
	recording = true;
	const stop = observe();
	const memoryStart = memory({ gc: false });
	if (sampleEveryS > 0 && onSample) {
		const end = performance.now() + measureS * 1000;
		let next = performance.now() + sampleEveryS * 1000;
		while (performance.now() < end) {
			await sleep(Math.max(0, Math.min(next, end) - performance.now()));
			if (performance.now() >= next) {
				await onSample({
					counters,
					sample,
					setRecording: (value) => {
						recording = value;
					},
				});
				next += sampleEveryS * 1000;
			}
		}
	} else {
		await sleep(measureS * 1000);
	}
	recording = false;
	const run = await stop();
	const memoryEnd = memory({ gc: false });
	stopping = true;
	return {
		chatCount,
		calls,
		turns,
		opens,
		errors,
		counters,
		run,
		memoryStart,
		memoryEnd,
		finish: async () => {
			await Promise.allSettled(running);
		},
	};
}

/** The thresholds of a sustained rate. */
const P99_CALL_MS = 50;
const LOOP_P99_MS = 100;

async function throughputChild(backend, rate, warmupS, measureS) {
	const before = memory();
	const gym = await loadGym(backend);
	const afterStart = memory();
	const result = await loadRun(gym, { rate, warmupS, measureS });
	const live = memory();
	const liveWorkerHeap = await workerHeap(gym);
	const total = result.counters.calls + result.counters.failed;
	const call = result.calls.summary();
	const achieved = result.counters.calls / (result.run.wallMs / 1000);
	const failedPct = total > 0 ? (result.counters.failed / total) * 100 : 0;
	const reasons = [];
	if (call.p99 > P99_CALL_MS) reasons.push(`call p99 ${call.p99.toFixed(1)} ms > ${P99_CALL_MS}`);
	if (result.run.loopP99 > LOOP_P99_MS)
		reasons.push(`loop p99 ${result.run.loopP99.toFixed(1)} ms > ${LOOP_P99_MS}`);
	if (achieved < rate * 0.95) reasons.push(`achieved ${Math.round(achieved)}/s < 95 % of offered`);
	if (failedPct > 1) reasons.push(`failed ${failedPct.toFixed(2)} %`);
	return {
		backend,
		rate,
		chats: result.chatCount,
		achieved,
		opensPerS: result.counters.opens / (result.run.wallMs / 1000),
		calls: total,
		failed: result.counters.failed,
		openFailed: result.counters.openFailed,
		failedPct,
		errors: result.errors,
		call,
		turn: result.turns.summary(),
		open: result.opens.summary(),
		...result.run,
		cpuPct: (result.run.cpuMs / result.run.wallMs) * 100,
		before,
		afterStart,
		memoryEnd: result.memoryEnd,
		live,
		liveWorkerHeap,
		zigMemory: backend === 'zig' ? await gym.memory() : undefined,
		pass: reasons.length === 0,
		reasons,
	};
}

// ---------------------------------------------------------------------------------------------
// soak
// ---------------------------------------------------------------------------------------------

async function soakChild(backend, rate, minutes) {
	const gym = await loadGym(backend);
	const samples = [];
	const start = performance.now();
	let lastCalls = 0;
	let lastFailed = 0;
	const onSample = async ({ counters, sample, setRecording }) => {
		// A forced GC each 5 minutes gives the live heap. Calls are not recorded around it, so
		// its pause does not show in the latency.
		const forced = samples.length % 5 === 4;
		if (forced) setRecording(false);
		const usage = memory({ gc: forced });
		samples.push({
			minute: (performance.now() - start) / 60_000,
			forcedGc: forced,
			...usage,
			workerHeap: await workerHeap(gym),
			calls: counters.calls - lastCalls,
			failed: counters.failed - lastFailed,
			window: sample.calls.summary(),
		});
		lastCalls = counters.calls;
		lastFailed = counters.failed;
		sample.calls = new Histogram();
		if (forced) {
			await sleep(1_000);
			setRecording(true);
		}
	};
	const result = await loadRun(gym, {
		rate,
		warmupS: 30,
		measureS: minutes * 60,
		sampleEveryS: 60,
		onSample,
	});
	const final = memory();
	const total = result.counters.calls + result.counters.failed;
	return {
		backend,
		rate,
		minutes,
		chats: result.chatCount,
		calls: total,
		failed: result.counters.failed,
		errors: result.errors,
		achieved: result.counters.calls / (result.run.wallMs / 1000),
		call: result.calls.summary(),
		...result.run,
		samples,
		final,
	};
}

// ---------------------------------------------------------------------------------------------
// worlds: one chat with a large world, saved and restored through Redis
// ---------------------------------------------------------------------------------------------

/** The save script of `RedisSimulationWorldStore`. */
const SAVE_SCRIPT = `
local current = redis.call('HGET', KEYS[1], 'revision')
if (current or '') ~= ARGV[1] then return false end
local time = redis.call('TIME')
local revision = tonumber(time[1]) * 1000000 + tonumber(time[2])
if current and tonumber(current) >= revision then revision = tonumber(current) + 1 end
local text = string.format('%.0f', revision)
redis.call('HSET', KEYS[1], 'revision', text, 'data', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return text
`;

function redisStore(url) {
	const Redis = require('ioredis');
	const client = new Redis(url);
	const prefix = `push-${randomUUID()}`;
	const key = (chat) => `${prefix}:agent-test-world:${chat}`;
	return {
		async save(chat, data) {
			await client.del(key(chat));
			return await client.eval(SAVE_SCRIPT, 1, key(chat), '', data, String(30 * 60_000));
		},
		async load(chat) {
			const [, data] = await client.hmget(key(chat), 'revision', 'data');
			return data;
		},
		async close() {
			const keys = await client.keys(`${prefix}:*`);
			if (keys.length > 0) await client.del(...keys);
			await client.quit();
		},
	};
}

async function grow(chat, kind, size) {
	if (kind === 'slack') {
		for (let n = 0; n < size; n++) {
			await chat.call('slack', 'POST', 'https://slack.com/api/chat.postMessage', {
				channel: GENERAL,
				text: `A message of about fifty characters, number ${n}`,
			});
		}
	} else if (kind === 'sheet') {
		for (let rows = 1; rows < size; ) {
			const batch = Math.min(500, size - rows);
			await chat.call(
				'google-sheets',
				'POST',
				`${SHEETS}/${chat.doc}/values/Sheet1!A:C:append?valueInputOption=RAW`,
				{ values: Array.from({ length: batch }, (_, n) => [`r${rows + n}`, rows + n, true]) },
			);
			rows += batch;
		}
	} else {
		for (let n = 0; n < size; n++) {
			await chat.call('linear', 'POST', 'https://api.linear.app/graphql', {
				query:
					'mutation IssueCreate($title: String!, $teamId: String!) { issueCreate(input: { title: $title, teamId: $teamId }) { success issue { id identifier } } }',
				variables: { title: `Issue ${n}`, teamId: chat.teamId },
			});
		}
	}
}

async function worldChild(backend, kind, size, redisUrl) {
	require('ioredis');
	const before = memory();
	const gym = await loadGym(backend);
	const chat = await Chat.open(gym, 'world');
	await chat.prepare();
	const empty = memory();
	const growStart = performance.now();
	let growError;
	try {
		await grow(chat, kind, size);
	} catch (error) {
		growError = errorCode(error);
	}
	const growMs = performance.now() - growStart;
	const grown = memory();
	const grownWorkerHeap = await workerHeap(gym);
	const tenantMemory = backend === 'zig' ? await chat.tenant.memory() : undefined;
	const perCall = {};
	for (const [name, , run] of MIX) {
		const hist = new Histogram();
		let failed = 0;
		let firstError;
		for (let n = 0; n < 220; n++) {
			const start = performance.now();
			try {
				await run(chat);
				if (n >= 20) hist.add(performance.now() - start);
			} catch (error) {
				failed++;
				firstError ??= errorCode(error);
			}
		}
		perCall[name] = { ...hist.summary(), failed, firstError };
	}
	const store = redisStore(redisUrl);
	const other = await loadGym(backend);
	const reps = size >= 1_000_000 ? 3 : 5;
	const turns = [];
	let saveError;
	try {
		for (let rep = 0; rep < reps; rep++) {
			const t = {};
			let at = performance.now();
			const snapshot = await chat.tenant.export();
			t.exportMs = performance.now() - at;
			at = performance.now();
			const data = JSON.stringify({
				format: 'n8n-agent-test-chat',
				version: 1,
				backend: 'shared-simulation-layer',
				worldId: 'world',
				world: snapshot,
				heldActions: [],
				marked: true,
				createdAt: Date.now(),
			});
			t.stringifyMs = performance.now() - at;
			t.bytes = Buffer.byteLength(data);
			at = performance.now();
			await store.save('world', data);
			t.redisSaveMs = performance.now() - at;
			at = performance.now();
			const loaded = await store.load('world');
			t.redisLoadMs = performance.now() - at;
			at = performance.now();
			const parsed = JSON.parse(loaded);
			t.parseMs = performance.now() - at;
			at = performance.now();
			const restored = await Chat.restore(other, `world-${rep}`, parsed.world);
			t.importMs = performance.now() - at;
			at = performance.now();
			await restored.call(
				'slack',
				'GET',
				`https://slack.com/api/conversations.history?channel=${GENERAL}&limit=20`,
			);
			t.firstCallMs = performance.now() - at;
			t.saveMs = t.exportMs + t.stringifyMs + t.redisSaveMs;
			t.restoreMs = t.redisLoadMs + t.parseMs + t.importMs + t.firstCallMs;
			if (rep === reps - 1) {
				t.restoredMemory = memory();
				t.restoredWorkerHeap = await workerHeap(other);
			}
			await restored.close();
			turns.push(t);
		}
	} catch (error) {
		saveError = errorCode(error);
	}
	await store.close();
	other.close();
	await chat.close();
	gym.close();
	if (typeof gym.whenStopped === 'function') await gym.whenStopped();
	if (typeof other.whenStopped === 'function') await other.whenStopped();
	return {
		backend,
		kind,
		size,
		growMs,
		growError,
		before,
		empty,
		grown,
		grownWorkerHeap,
		tenantMemory,
		perCall,
		turns,
		saveError,
	};
}

// ---------------------------------------------------------------------------------------------
// Parent
// ---------------------------------------------------------------------------------------------

function nodeFlags() {
	return ['--expose-gc', `--max-old-space-size=${HEAP_MB}`];
}

/** Runs a child to its end. A crash (for example out of memory) is a result, not an error. */
function runChild(args, { timeoutMs = 60 * 60_000 } = {}) {
	return new Promise((resolve) => {
		const start = Date.now();
		const child = spawn(process.execPath, [...nodeFlags(), SELF, ...args], {
			env: process.env,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk) => {
			stdout = (stdout + chunk).slice(-4 * MB);
		});
		child.stderr.on('data', (chunk) => {
			stderr = (stderr + chunk).slice(-8_000);
		});
		const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
		child.on('close', (code, signal) => {
			clearTimeout(timer);
			const line = stdout.split('\n').find((text) => text.startsWith('RESULT '));
			const wallS = (Date.now() - start) / 1000;
			if (code === 0 && line) {
				const parsed = JSON.parse(line.slice(7));
				resolve({ ok: true, wallS, ...parsed });
			} else {
				resolve({
					ok: false,
					wallS,
					code,
					signal,
					timedOut: Date.now() - start >= timeoutMs,
					stderrTail: stderr.slice(-1_500),
				});
			}
		});
	});
}

function save(run, data) {
	mkdirSync(DATA_DIR, { recursive: true });
	writeFileSync(join(DATA_DIR, `${run}.json`), `${JSON.stringify(data, null, 1)}\n`);
}

function settings() {
	return {
		memoryMb: MEMORY_MB,
		heapMb: HEAP_MB,
		zig: { version: ZIG_VERSION, options: { ...ZIG_OPTIONS, outboundFetch: 'throws' } },
		zigCapacity: zigCapacity(),
		tsLimits: { ...TS_LIMITS, maxBytes: 'Infinity', maxBytesPerTenant: 'Infinity' },
		tswMaxHeapMb: HEAP_MB,
		nodeFlags: nodeFlags(),
		platform: {
			os: `${os.platform()} ${os.release()}`,
			arch: os.arch(),
			cpu: `${os.cpus()[0]?.model ?? 'unknown'} × ${os.cpus().length}`,
			memoryMb: Math.round(os.totalmem() / MB),
			node: process.version,
		},
	};
}

const log = (message) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${message}`);

const crashed = (result) => (result.ok ? undefined : result);

async function runBurst() {
	const backends = list(flag('backends', 'zig,ts,tsw'));
	const levels = list(flag('levels', '1000,5000,10000,25000,50000')).map(Number);
	const rounds = Number(flag('rounds', '20'));
	const data = { settings: settings(), rounds, results: [] };
	for (const backend of backends) {
		for (const chats of levels) {
			log(`burst ${backend} ${chats}`);
			const result = await runChild([
				'--child=burst',
				`--backend=${backend}`,
				`--chats=${chats}`,
				`--rounds=${rounds}`,
			]);
			const entry = { backend, chats, ...result };
			const value = result.result;
			entry.limitReason = crashed(result)
				? `child died (code ${result.code}, signal ${result.signal})`
				: value.failedPct > 1
					? `failed ${value.failedPct.toFixed(2)} % of calls`
					: value.opened < chats
						? `opened ${value.opened} of ${chats} chats`
						: value.round.max > 10_000
							? `round max ${(value.round.max / 1000).toFixed(1)} s`
							: undefined;
			data.results.push(entry);
			save(flag('name', 'burst'), data);
			if (entry.limitReason) {
				log(`burst ${backend} stops at ${chats}: ${entry.limitReason}`);
				break;
			}
		}
	}
}

async function runFair1000() {
	const data = { settings: settings(), results: [] };
	for (const [backend, capacity] of [
		['zig', 'default'],
		['zig', 'raised'],
		['ts', 'raised'],
	]) {
		log(`fair1000 ${backend} ${capacity}`);
		const result = await runChild([
			'--child=burst',
			`--backend=${backend}`,
			'--chats=1000',
			'--rounds=30',
			'--pre-rounds=2',
			'--export-sample=50',
			`--zig-capacity=${capacity}`,
		]);
		data.results.push({ backend, capacity, ...result });
		save('fair1000', data);
	}
}

async function throughputSearch(backend, { rates, warmupS, measureS, tag }) {
	const steps = [];
	let lastPass;
	let firstFail;
	for (const rate of rates) {
		log(`${tag} ${backend} ${rate}/s`);
		const result = await runChild([
			'--child=throughput',
			`--backend=${backend}`,
			`--rate=${rate}`,
			`--warmup=${warmupS}`,
			`--measure=${measureS}`,
		]);
		const pass = result.ok && result.result.pass;
		steps.push({ rate, ...result });
		if (pass) lastPass = rate;
		else {
			firstFail = rate;
			break;
		}
	}
	// Two halvings between the last rate that passed and the first that failed.
	for (let n = 0; n < 2 && lastPass !== undefined && firstFail !== undefined; n++) {
		const rate = Math.round((lastPass + firstFail) / 2 / 100) * 100;
		if (rate <= lastPass || rate >= firstFail) break;
		log(`${tag} ${backend} ${rate}/s (bisect)`);
		const result = await runChild([
			'--child=throughput',
			`--backend=${backend}`,
			`--rate=${rate}`,
			`--warmup=${warmupS}`,
			`--measure=${measureS}`,
		]);
		steps.push({ rate, bisect: true, ...result });
		if (result.ok && result.result.pass) lastPass = rate;
		else firstFail = rate;
	}
	return { backend, sustained: lastPass ?? 0, firstFail, steps };
}

const DEFAULT_RATES =
	'2000,5000,10000,20000,30000,40000,50000,60000,80000,100000,120000,150000,200000';

async function runThroughput() {
	const backends = list(flag('backends', 'zig,ts,tsw'));
	const rates = list(flag('rates', DEFAULT_RATES)).map(Number);
	const data = {
		settings: settings(),
		model: {
			callsPerTurn: CALLS_PER_TURN,
			turnsPerChat: TURNS_PER_CHAT,
			thinkMs: [THINK_MIN_MS, THINK_MAX_MS],
			chatRate: CHAT_RATE,
			p99CallMs: P99_CALL_MS,
			loopP99Ms: LOOP_P99_MS,
		},
		results: [],
	};
	for (const backend of backends) {
		data.results.push(
			await throughputSearch(backend, {
				rates,
				warmupS: Number(flag('warmup', '20')),
				measureS: Number(flag('measure', '30')),
				tag: 'throughput',
			}),
		);
		save(flag('name', 'throughput'), data);
	}
}

async function runSoak() {
	const minutes = Number(flag('minutes', '30'));
	const backends = list(flag('backends', 'zig,ts,tsw'));
	const data = { settings: settings(), minutes, parallel: true, results: [] };
	// The three soaks run at the same time, each in a child of its own, on 18 cores.
	const results = await Promise.all(
		backends.map((backend) => {
			const rate = Number(flag(`rate-${backend}`, '0'));
			log(`soak ${backend} ${rate}/s for ${minutes} min`);
			return runChild(
				['--child=soak', `--backend=${backend}`, `--rate=${rate}`, `--minutes=${minutes}`],
				{ timeoutMs: (minutes + 20) * 60_000 },
			).then((result) => ({ backend, rate, ...result }));
		}),
	);
	data.results = results;
	save('soak', data);
}

function docker(args, { quiet = false } = {}) {
	const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * MB });
	if (result.status !== 0 && !quiet) {
		throw new Error(`docker ${args[0]} failed: ${result.stderr.trim().slice(0, 500)}`);
	}
	return result;
}

async function startRedis() {
	const name = `ai-gym-scale-push-redis-${randomUUID().slice(0, 8)}`;
	docker(['run', '-d', '--rm', '--name', name, '-p', '127.0.0.1::6379', REDIS_IMAGE]);
	const port = docker(['port', name, '6379']).stdout.trim().split('\n')[0].split(':').pop();
	for (let attempt = 0; attempt < 60; attempt++) {
		if (docker(['exec', name, 'redis-cli', 'ping'], { quiet: true }).stdout.trim() === 'PONG') {
			return { name, url: `redis://127.0.0.1:${port}` };
		}
		await sleep(500);
	}
	docker(['stop', name], { quiet: true });
	throw new Error('Redis did not start');
}

async function runWorlds() {
	const backends = list(flag('backends', 'zig,ts'));
	const cases = list(flag('cases', 'slack:100000,slack:1000000,sheet:100000,linear:10000')).map(
		(item) => {
			const [kind, size] = item.split(':');
			return { kind, size: Number(size) };
		},
	);
	const redis = await startRedis();
	const data = { settings: settings(), redis: REDIS_IMAGE, results: [] };
	try {
		for (const { kind, size } of cases) {
			for (const backend of backends) {
				log(`worlds ${backend} ${kind} ${size}`);
				const result = await runChild([
					'--child=world',
					`--backend=${backend}`,
					`--kind=${kind}`,
					`--size=${size}`,
					`--redis=${redis.url}`,
				]);
				data.results.push({ backend, kind, size, ...result });
				save('worlds', data);
			}
		}
	} finally {
		docker(['stop', redis.name], { quiet: true });
	}
}

/** `throughput` in a Linux container with a memory limit; the Zig addon is installed in it. */
async function runContainer() {
	const limits = list(flag('limits', '512,1024,2048')).map(Number);
	const backends = flag('backends', 'zig,ts');
	const rates = flag('rates', DEFAULT_RATES);
	const data = { image: NODE_IMAGE, results: [] };
	const addon = `/opt/zig/node_modules/@n8n/ai-gym-linux-${process.arch}/aigym.node`;
	for (const limit of limits) {
		const name = `ai-gym-scale-push-node-${randomUUID().slice(0, 8)}`;
		log(`container ${limit} MB (${name})`);
		const inner = [
			`npm install --silent --no-save --no-package-lock --prefix /opt/zig @n8n/ai-gym-linux-${process.arch}@${ZIG_VERSION} 1>&2`,
			[
				'exec node',
				SELF,
				'--inside=true',
				`--mem-mb=${limit}`,
				`--backends=${backends}`,
				`--rates=${rates}`,
				`--warmup=${flag('warmup', '20')}`,
				`--measure=${flag('measure', '30')}`,
			].join(' '),
		].join(' && ');
		const result = spawnSync(
			'docker',
			[
				'run',
				'--rm',
				'--name',
				name,
				`--memory=${limit}m`,
				`--memory-swap=${limit}m`,
				'-e',
				`AIGYM_ADDON_PATH=${addon}`,
				'-v',
				`${ROOT}:${ROOT}:ro`,
				'-w',
				CLI_DIR,
				NODE_IMAGE,
				'sh',
				'-c',
				inner,
			],
			{ encoding: 'utf8', maxBuffer: 256 * MB, timeout: 3 * 60 * 60_000 },
		);
		docker(['stop', name], { quiet: true });
		const line = (result.stdout ?? '').split('\n').find((text) => text.startsWith('RESULT '));
		data.results.push(
			line
				? { limit, ...JSON.parse(line.slice(7)) }
				: { limit, error: (result.stderr ?? '').slice(-3_000), status: result.status },
		);
		save(flag('name', 'container'), data);
	}
}

async function inside() {
	const backends = list(flag('backends', 'zig,ts'));
	const rates = list(flag('rates', DEFAULT_RATES)).map(Number);
	const out = { settings: settings(), cgroup: cgroupLimit(), results: [] };
	for (const backend of backends) {
		out.results.push(
			await throughputSearch(backend, {
				rates,
				warmupS: Number(flag('warmup', '20')),
				measureS: Number(flag('measure', '30')),
				tag: `container ${MEMORY_MB} MB`,
			}),
		);
	}
	console.log(`RESULT ${JSON.stringify(out)}`);
}

function cgroupLimit() {
	try {
		const raw = readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
		return raw === 'max' ? 'none' : `${Math.round(Number(raw) / MB)} MB`;
	} catch {
		return 'none';
	}
}

async function child(kind) {
	const backend = flag('backend', 'ts');
	let result;
	if (kind === 'burst') {
		result = await burstChild(
			backend,
			Number(flag('chats')),
			Number(flag('rounds', '20')),
			Number(flag('export-sample', '0')),
		);
	} else if (kind === 'throughput') {
		result = await throughputChild(
			backend,
			Number(flag('rate')),
			Number(flag('warmup', '20')),
			Number(flag('measure', '30')),
		);
	} else if (kind === 'soak') {
		result = await soakChild(backend, Number(flag('rate')), Number(flag('minutes', '30')));
	} else {
		result = await worldChild(backend, flag('kind'), Number(flag('size')), flag('redis'));
	}
	console.log(
		`RESULT ${JSON.stringify({ result, native: nativeEvidence(), settings: settings() })}`,
	);
	process.exit(0);
}

async function main() {
	const kind = flag('child');
	if (kind) return await child(kind);
	if (flag('inside') === 'true') return await inside();
	const run = flag('run');
	const runs = {
		burst: runBurst,
		fair1000: runFair1000,
		throughput: runThroughput,
		soak: runSoak,
		worlds: runWorlds,
		container: runContainer,
	};
	if (!runs[run]) throw new Error(`Unknown --run=${run}`);
	await runs[run]();
	log('done');
}

await main();
