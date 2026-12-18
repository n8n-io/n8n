import type { Logger } from '@n8n/backend-common';
import type { WorkflowPublishedDataService } from '@n8n/backend-services';
import { EngineConfig, type StorageConfig } from '@n8n/config';
import type { IWorkflowDb } from '@n8n/db';
import Redis from 'ioredis';
import type {
	IRun,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	IWorkflowExecutionDataProcess,
} from 'n8n-workflow';
import { createRunExecutionData, Workflow } from 'n8n-workflow';

function makeDeferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { mock } from 'vitest-mock-extended';

import type { ActiveExecutions } from '@/active-executions';
import type { ErrorReporter } from '@/error-reporter';
import type { EventService } from '@/events/event.service';
import type { ExecutionService } from '@/executions/execution.service';
import { isExecutionIdHp, type ExecutionIdHp } from '@/executions/execution-id';
import type { NodeTypes } from '@/node-types';
import type { ScheduleTriggerJobRegistrar } from '@/scheduling/schedule-trigger-node/schedule-trigger-job-registrar';
import type { OwnershipService } from '@/services/ownership.service';
import type { WorkflowStaticDataService } from '@/services/workflow-static-data.service';
import type { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import type { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import type { EngineV2ActiveTriggers } from '@/workflows/triggers/engine-v2-active-triggers';
import type { PollCursorService } from '@/workflows/triggers/poll-cursor.service';
import { TriggerExecutionContextFactory } from '@/workflows/triggers/trigger-execution-context.factory';

import { HpEngineClient, HpEngineRequestError } from '../hp-engine.client';
import { HpEngineCompatibilityService } from '../hp-engine-compatibility.service';
import { HpEngineDispatcher } from '../hp-engine-dispatcher.service';
import type { HpTriggerBrokerProtocol } from '../hp-engine.types';

const WFRT_BIN = process.env.HP_WFRT_BIN ?? '/tmp/hp-engine-bin/wfrt-rs';
const WFC_BIN = process.env.HP_WFC_BIN ?? '/tmp/hp-engine-bin/wfc-rs';
const HAS_BINARIES = existsSync(WFRT_BIN) && existsSync(WFC_BIN);

function getFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.listen(0, '127.0.0.1', () => {
			const addr = srv.address();
			if (!addr || typeof addr === 'string') {
				srv.close(() => reject(new Error('Failed to bind ephemeral port')));
				return;
			}
			const { port } = addr;
			srv.close(() => resolve(port));
		});
		srv.on('error', reject);
	});
}

async function waitForReady(client: HpEngineClient, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await client.getReady()) return;
		await new Promise((r) => setTimeout(r, 75));
	}
	throw new Error('wfrt-rs server did not become ready in time');
}

function rawHttpRequest(
	port: number,
	method: string,
	urlPath: string,
	headersList: Array<[string, string]>,
	body?: string,
): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const socket = connect(port, '127.0.0.1', () => {
			const buf = body ? Buffer.from(body, 'utf8') : Buffer.alloc(0);
			let req = `${method} ${urlPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n`;
			for (const [k, v] of headersList) {
				req += `${k}: ${v}\r\n`;
			}
			if (buf.length > 0) {
				req += `Content-Length: ${buf.length}\r\n`;
			}
			req += '\r\n';
			socket.write(req);
			if (buf.length > 0) socket.write(buf);
		});
		const chunks: Buffer[] = [];
		socket.on('data', (chunk) => chunks.push(chunk));
		socket.on('end', () => {
			const raw = Buffer.concat(chunks).toString('utf8');
			const [head, ...rest] = raw.split('\r\n\r\n');
			const statusLine = head.split('\r\n')[0] ?? '';
			const status = Number.parseInt(statusLine.split(' ')[1] ?? '0', 10);
			resolve({ status, body: rest.join('\r\n\r\n') });
		});
		socket.on('error', reject);
	});
}

function createBaseWorkflow(overrides: Partial<IWorkflowBase>): IWorkflowBase {
	const now = new Date();
	return {
		id: 'shared-trigger-wf',
		name: 'Shared Trigger Workflow',
		active: true,
		isArchived: false,
		nodes: [],
		connections: {},
		createdAt: now,
		updatedAt: now,
		versionId: 'v1',
		activeVersionId: 'v1',
		...overrides,
	};
}

function createNativeScheduleTriggerWorkflow(id: string, tenantTag: string): IWorkflowBase {
	return createBaseWorkflow({
		id,
		name: `Schedule Trigger ${tenantTag}`,
		nodes: [
			{
				id: 't1',
				name: 'Schedule Trigger',
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1.2,
				position: [0, 0],
				parameters: {
					rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] },
				},
			},
			{
				id: 't2',
				name: 'Set',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [220, 0],
				parameters: {
					mode: 'manual',
					assignments: {
						assignments: [
							{ id: 'a1', name: 'tenantTag', value: tenantTag, type: 'string' },
							{
								id: 'a2',
								name: 'echoed',
								value: '={{ $json.msg || "scheduled" }}',
								type: 'string',
							},
						],
					},
				},
			},
		],
		connections: {
			'Schedule Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
		},
	});
}

function createNativeWaitTriggerWorkflow(
	id: string,
	tenantTag: string,
	waitSeconds = 10,
): IWorkflowBase {
	return createBaseWorkflow({
		id,
		name: `Slow Trigger ${tenantTag}`,
		nodes: [
			{
				id: 'w1',
				name: 'Schedule Trigger',
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1.2,
				position: [0, 0],
				parameters: {
					rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] },
				},
			},
			{
				id: 'w2',
				name: 'Wait',
				type: 'n8n-nodes-base.wait',
				typeVersion: 1.1,
				position: [220, 0],
				parameters: {
					resume: 'timeInterval',
					amount: waitSeconds,
					unit: 'seconds',
				},
			},
			{
				id: 'w3',
				name: 'Set',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [440, 0],
				parameters: {
					mode: 'manual',
					assignments: {
						assignments: [{ id: 'a1', name: 'tenantTag', value: tenantTag, type: 'string' }],
					},
				},
			},
		],
		connections: {
			'Schedule Trigger': { main: [[{ node: 'Wait', type: 'main', index: 0 }]] },
			Wait: { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
		},
	});
}

function createBrokerTriggerWorkflow(
	id: string,
	nodeType:
		| 'n8n-nodes-base.kafkaTrigger'
		| 'n8n-nodes-base.rabbitmqTrigger'
		| 'n8n-nodes-base.mqttTrigger'
		| 'n8n-nodes-base.redisTrigger',
): IWorkflowBase {
	return createBaseWorkflow({
		id,
		name: `Broker Trigger ${nodeType}`,
		nodes: [
			{
				id: 'b1',
				name: 'Broker Trigger',
				type: nodeType,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				id: 'b2',
				name: 'Set',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [220, 0],
				parameters: {
					mode: 'manual',
					assignments: {
						assignments: [{ id: 'a1', name: 'handledBy', value: 'n8n-fallback', type: 'string' }],
					},
				},
			},
		],
		connections: {
			'Broker Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
		},
	});
}

function extractAllJsonFromRun(
	runData: Record<
		string,
		Array<{ data?: { main?: Array<Array<{ json: Record<string, unknown> }>> } }>
	>,
): Array<Record<string, unknown>> {
	return Object.values(runData).flatMap((tasks) =>
		tasks.flatMap(
			(task) => task.data?.main?.flatMap((branch) => branch?.map((item) => item.json) ?? []) ?? [],
		),
	);
}

// ============================================================================
// In-process real TCP Redis Streams (RESP2) server for ioredis E2E
// ============================================================================

interface RedisStreamEntry {
	id: string;
	fields: string[];
}

class InProcessRedisStreamsServer {
	private server: Server | null = null;
	private port = 0;
	private seq = 0;
	private readonly streams = new Map<string, RedisStreamEntry[]>();
	private readonly groupCursors = new Map<string, number>();
	readonly ackedIds: Array<{ stream: string; group: string; id: string }> = [];

	async start(): Promise<number> {
		this.port = await getFreePort();
		this.server = createServer((socket) => this.handleConnection(socket));
		await new Promise<void>((resolve) => this.server!.listen(this.port, '127.0.0.1', resolve));
		return this.port;
	}

	async stop(): Promise<void> {
		if (!this.server) return;
		await new Promise<void>((resolve) => this.server!.close(() => resolve()));
		this.server = null;
	}

	private handleConnection(socket: Socket): void {
		let buffer = '';
		socket.on('data', (chunk) => {
			buffer += chunk.toString('utf8');
			for (;;) {
				const parsed = this.tryParseRespArray(buffer);
				if (!parsed) break;
				buffer = parsed.rest;
				const reply = this.executeCommand(parsed.args);
				socket.write(reply);
			}
		});
	}

	private tryParseRespArray(input: string): { args: string[]; rest: string } | null {
		if (!input.startsWith('*')) return null;
		const firstCrlf = input.indexOf('\r\n');
		if (firstCrlf === -1) return null;
		const count = Number.parseInt(input.slice(1, firstCrlf), 10);
		if (Number.isNaN(count) || count < 0) return null;
		let pos = firstCrlf + 2;
		const args: string[] = [];
		for (let i = 0; i < count; i++) {
			if (input[pos] !== '$') return null;
			const lenEnd = input.indexOf('\r\n', pos);
			if (lenEnd === -1) return null;
			const byteLen = Number.parseInt(input.slice(pos + 1, lenEnd), 10);
			const dataStart = lenEnd + 2;
			const dataEnd = dataStart + byteLen;
			if (input.length < dataEnd + 2) return null;
			args.push(input.slice(dataStart, dataEnd));
			pos = dataEnd + 2;
		}
		return { args, rest: input.slice(pos) };
	}

	private respBulk(val: string): string {
		return `$${Buffer.byteLength(val)}\r\n${val}\r\n`;
	}

	private executeCommand(args: string[]): string {
		const cmd = (args[0] ?? '').toUpperCase();
		if (cmd === 'PING') return '+PONG\r\n';
		if (cmd === 'INFO') return this.respBulk('redis_version:7.4.0\r\n');
		if (cmd === 'CLIENT' || cmd === 'SELECT' || cmd === 'QUIT') return '+OK\r\n';

		if (cmd === 'XADD') {
			const stream = args[1] ?? '';
			const idArg = args[2] ?? '*';
			const id = idArg === '*' ? `${Date.now()}-${++this.seq}` : idArg;
			const fields = args.slice(3);
			const list = this.streams.get(stream) ?? [];
			list.push({ id, fields });
			this.streams.set(stream, list);
			return this.respBulk(id);
		}

		if (cmd === 'XGROUP') {
			const sub = (args[1] ?? '').toUpperCase();
			if (sub === 'CREATE') {
				const stream = args[2] ?? '';
				const group = args[3] ?? '';
				const key = `${stream}::${group}`;
				if (!this.streams.has(stream)) this.streams.set(stream, []);
				if (!this.groupCursors.has(key)) this.groupCursors.set(key, 0);
				return '+OK\r\n';
			}
			return '+OK\r\n';
		}

		if (cmd === 'XREADGROUP') {
			const groupIdx = args.findIndex((a) => a.toUpperCase() === 'GROUP');
			const streamsIdx = args.findIndex((a) => a.toUpperCase() === 'STREAMS');
			const group = groupIdx >= 0 ? (args[groupIdx + 1] ?? '') : '';
			const stream = streamsIdx >= 0 ? (args[streamsIdx + 1] ?? '') : '';
			const key = `${stream}::${group}`;
			const entries = this.streams.get(stream) ?? [];
			const cursor = this.groupCursors.get(key) ?? 0;
			if (cursor >= entries.length) return '*-1\r\n';
			const batch = entries.slice(cursor);
			this.groupCursors.set(key, entries.length);

			let resp = `*1\r\n*2\r\n${this.respBulk(stream)}*${batch.length}\r\n`;
			for (const entry of batch) {
				resp += `*2\r\n${this.respBulk(entry.id)}*${entry.fields.length}\r\n`;
				for (const f of entry.fields) {
					resp += this.respBulk(f);
				}
			}
			return resp;
		}

		if (cmd === 'XACK') {
			const stream = args[1] ?? '';
			const group = args[2] ?? '';
			const ids = args.slice(3);
			for (const id of ids) {
				this.ackedIds.push({ stream, group, id });
			}
			return `:${ids.length}\r\n`;
		}

		return '+OK\r\n';
	}
}

// ============================================================================
// In-process real TCP MQTT 3.1.1 broker & client for MQTT E2E
// ============================================================================

function encodeMqttRemainingLength(len: number): Buffer {
	const bytes: number[] = [];
	let x = len;
	do {
		let digit = x % 128;
		x = Math.floor(x / 128);
		if (x > 0) digit |= 0x80;
		bytes.push(digit);
	} while (x > 0);
	return Buffer.from(bytes);
}

function encodeMqttString(str: string): Buffer {
	const data = Buffer.from(str, 'utf8');
	const len = Buffer.alloc(2);
	len.writeUInt16BE(data.length, 0);
	return Buffer.concat([len, data]);
}

function buildMqttPacket(headerByte: number, payload: Buffer): Buffer {
	return Buffer.concat([
		Buffer.from([headerByte]),
		encodeMqttRemainingLength(payload.length),
		payload,
	]);
}

class InProcessMqttBroker {
	private server: Server | null = null;
	private port = 0;
	private readonly subscriptions = new Map<Socket, Set<string>>();

	async start(): Promise<number> {
		this.port = await getFreePort();
		this.server = createServer((socket) => this.handleClient(socket));
		await new Promise<void>((resolve) => this.server!.listen(this.port, '127.0.0.1', resolve));
		return this.port;
	}

	async stop(): Promise<void> {
		for (const socket of this.subscriptions.keys()) {
			socket.destroy();
		}
		this.subscriptions.clear();
		if (!this.server) return;
		await new Promise<void>((resolve) => this.server!.close(() => resolve()));
		this.server = null;
	}

	private handleClient(socket: Socket): void {
		this.subscriptions.set(socket, new Set());
		let buf = Buffer.alloc(0);

		socket.on('close', () => {
			this.subscriptions.delete(socket);
		});

		socket.on('data', (chunk) => {
			buf = Buffer.concat([buf, chunk]);
			while (buf.length >= 2) {
				const type = (buf[0] >> 4) & 0x0f;
				let multiplier = 1;
				let remainingLen = 0;
				let idx = 1;
				let complete = false;
				while (idx < buf.length) {
					const encoded = buf[idx++];
					remainingLen += (encoded & 0x7f) * multiplier;
					multiplier *= 128;
					if ((encoded & 0x80) === 0) {
						complete = true;
						break;
					}
				}
				if (!complete || buf.length < idx + remainingLen) break;

				const body = buf.subarray(idx, idx + remainingLen);
				buf = buf.subarray(idx + remainingLen);

				if (type === 1) {
					socket.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
				} else if (type === 8) {
					const packetId = body.readUInt16BE(0);
					const topicLen = body.readUInt16BE(2);
					const topic = body.subarray(4, 4 + topicLen).toString('utf8');
					this.subscriptions.get(socket)?.add(topic);
					const suback = Buffer.from([0x90, 0x03, (packetId >> 8) & 0xff, packetId & 0xff, 0x00]);
					socket.write(suback);
				} else if (type === 3) {
					const topicLen = body.readUInt16BE(0);
					const topic = body.subarray(2, 2 + topicLen).toString('utf8');
					const msgPayload = body.subarray(2 + topicLen);
					const outPacket = buildMqttPacket(
						0x30,
						Buffer.concat([encodeMqttString(topic), msgPayload]),
					);
					for (const [subSock, topics] of this.subscriptions.entries()) {
						if (topics.has(topic) && !subSock.destroyed) {
							subSock.write(outPacket);
						}
					}
				} else if (type === 12) {
					socket.write(Buffer.from([0xd0, 0x00]));
				} else if (type === 14) {
					socket.end();
				}
			}
		});
	}
}

class SimpleMqttClient {
	private socket: Socket | null = null;
	private nextPacketId = 1;
	private readonly listeners = new Map<string, Array<(payload: string) => void>>();
	private buf = Buffer.alloc(0);

	async connect(port: number, clientId: string): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const sock = connect(port, '127.0.0.1', () => {
				const variableHeader = Buffer.from([
					0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c,
				]);
				const connectPkt = buildMqttPacket(
					0x10,
					Buffer.concat([variableHeader, encodeMqttString(clientId)]),
				);
				sock.write(connectPkt);
			});
			this.socket = sock;
			sock.once('error', reject);
			sock.on('data', (chunk) => {
				this.buf = Buffer.concat([this.buf, chunk]);
				while (this.buf.length >= 2) {
					const type = (this.buf[0] >> 4) & 0x0f;
					let multiplier = 1;
					let remainingLen = 0;
					let idx = 1;
					let complete = false;
					while (idx < this.buf.length) {
						const encoded = this.buf[idx++];
						remainingLen += (encoded & 0x7f) * multiplier;
						multiplier *= 128;
						if ((encoded & 0x80) === 0) {
							complete = true;
							break;
						}
					}
					if (!complete || this.buf.length < idx + remainingLen) break;
					const body = this.buf.subarray(idx, idx + remainingLen);
					this.buf = this.buf.subarray(idx + remainingLen);

					if (type === 2) {
						resolve();
					} else if (type === 3) {
						const topicLen = body.readUInt16BE(0);
						const topic = body.subarray(2, 2 + topicLen).toString('utf8');
						const msg = body.subarray(2 + topicLen).toString('utf8');
						for (const cb of this.listeners.get(topic) ?? []) cb(msg);
					}
				}
			});
		});
	}

	async subscribe(topic: string, handler: (payload: string) => void): Promise<void> {
		const list = this.listeners.get(topic) ?? [];
		list.push(handler);
		this.listeners.set(topic, list);
		const packetId = this.nextPacketId++;
		const idBuf = Buffer.alloc(2);
		idBuf.writeUInt16BE(packetId, 0);
		const subPkt = buildMqttPacket(
			0x82,
			Buffer.concat([idBuf, encodeMqttString(topic), Buffer.from([0x00])]),
		);
		this.socket?.write(subPkt);
		await new Promise((r) => setTimeout(r, 30));
	}

	publish(topic: string, payload: string): void {
		const pubPkt = buildMqttPacket(
			0x30,
			Buffer.concat([encodeMqttString(topic), Buffer.from(payload, 'utf8')]),
		);
		this.socket?.write(pubPkt);
	}

	disconnect(): void {
		if (!this.socket || this.socket.destroyed) return;
		this.socket.write(Buffer.from([0xe0, 0x00]));
		this.socket.end();
	}
}

// ============================================================================
// In-process Kafka & RabbitMQ broker harnesses for trigger-host E2E
// ============================================================================

interface KafkaMessage {
	topic: string;
	partition: number;
	offset: number;
	key?: string;
	value: Record<string, unknown>;
}

class InProcessKafkaBroker {
	private readonly topics = new Map<string, KafkaMessage[]>();
	private readonly groupOffsets = new Map<string, number>();

	produce(
		topic: string,
		value: Record<string, unknown>,
		key?: string,
		partition = 0,
	): KafkaMessage {
		const list = this.topics.get(topic) ?? [];
		const msg: KafkaMessage = { topic, partition, offset: list.length, key, value };
		list.push(msg);
		this.topics.set(topic, list);
		return msg;
	}

	poll(topic: string, groupId: string): KafkaMessage[] {
		const list = this.topics.get(topic) ?? [];
		const cursorKey = `${groupId}::${topic}`;
		const cursor = this.groupOffsets.get(cursorKey) ?? 0;
		return list.slice(cursor);
	}

	commitOffset(topic: string, groupId: string, nextOffset: number): void {
		this.groupOffsets.set(`${groupId}::${topic}`, nextOffset);
	}

	getCommittedOffset(topic: string, groupId: string): number {
		return this.groupOffsets.get(`${groupId}::${topic}`) ?? 0;
	}
}

interface RabbitMessage {
	deliveryTag: number;
	vhost: string;
	queue: string;
	body: Record<string, unknown>;
	acked: boolean;
	nacked: boolean;
}

class InProcessRabbitBroker {
	private nextTag = 1;
	private readonly queues = new Map<string, RabbitMessage[]>();

	publish(vhost: string, queue: string, body: Record<string, unknown>): RabbitMessage {
		const key = `${vhost}::${queue}`;
		const msg: RabbitMessage = {
			deliveryTag: this.nextTag++,
			vhost,
			queue,
			body,
			acked: false,
			nacked: false,
		};
		const list = this.queues.get(key) ?? [];
		list.push(msg);
		this.queues.set(key, list);
		return msg;
	}

	consume(vhost: string, queue: string): RabbitMessage[] {
		const list = this.queues.get(`${vhost}::${queue}`) ?? [];
		return list.filter((m) => !m.acked && !m.nacked);
	}

	ack(msg: RabbitMessage): void {
		msg.acked = true;
	}
}

// ============================================================================
// Tenant n8n instance fixture (mirrors two separate n8n instances -> 1 wfrt-rs)
// ============================================================================

interface TenantN8nInstance {
	tenantId: string;
	engineConfig: EngineConfig;
	client: HpEngineClient;
	compatibility: HpEngineCompatibilityService;
	dispatcher: HpEngineDispatcher;
	triggerContextFactory: TriggerExecutionContextFactory;
	activeExecutions: ReturnType<typeof mock<ActiveExecutions>>;
	nodeTypes: ReturnType<typeof mock<NodeTypes>>;
}

function createTenantN8nInstance(
	baseUrl: string,
	adminToken: string,
	tenantId: string,
): TenantN8nInstance {
	const engineConfig = new EngineConfig();
	engineConfig.hpEngineEnabled = true;
	engineConfig.hpEngineBaseUrl = baseUrl;
	engineConfig.hpEngineAdminToken = adminToken;
	engineConfig.hpEngineWfcBinaryPath = WFC_BIN;
	engineConfig.hpEngineTimeoutMs = 15_000;
	engineConfig.hpEngineTenantId = tenantId;

	const nodeTypes = mock<NodeTypes>();
	nodeTypes.exists.mockReturnValue(false);
	const scopedLogger = mock<Logger>();
	const logger = mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) });

	const compatibility = new HpEngineCompatibilityService(engineConfig, nodeTypes, logger);
	const client = new HpEngineClient(engineConfig);
	const dispatcher = new HpEngineDispatcher(engineConfig, compatibility, client, logger);

	const activeExecutions = mock<ActiveExecutions>();
	const executionService = mock<ExecutionService>();
	const workflowExecutionService = mock<WorkflowExecutionService>();
	workflowExecutionService.runWorkflow.mockImplementation(
		async (freshWorkflowData, _node, _data, _additionalData, mode) => {
			const routed = await dispatcher.tryRouteAndRun({
				executionMode: mode,
				workflowData: freshWorkflowData,
				executionData: createRunExecutionData(),
			});
			if (routed) return routed;
			return 'n8n-fallback-exec-id';
		},
	);

	const engineV2ActiveTriggers = mock<EngineV2ActiveTriggers>();
	engineV2ActiveTriggers.handlesWorkflow.mockReturnValue(false);
	const workflowPublisherService = mock<WorkflowPublisherService>();
	workflowPublisherService.findPublisherUserId.mockResolvedValue(undefined);
	const ownershipService = mock<OwnershipService>();
	ownershipService.getWorkflowProjectCached.mockResolvedValue(undefined);

	const triggerContextFactory = new TriggerExecutionContextFactory(
		logger,
		mock<ErrorReporter>(),
		activeExecutions,
		mock<EventService>(),
		executionService,
		mock<WorkflowStaticDataService>(),
		workflowExecutionService,
		mock<StorageConfig>(),
		mock<WorkflowPublishedDataService>(),
		mock<ScheduleTriggerJobRegistrar>(),
		ownershipService,
		nodeTypes,
		mock<PollCursorService>(),
		engineV2ActiveTriggers,
		workflowPublisherService,
		dispatcher,
	);

	return {
		tenantId,
		engineConfig,
		client,
		compatibility,
		dispatcher,
		triggerContextFactory,
		activeExecutions,
		nodeTypes,
	};
}

// ============================================================================
// E2E Test Suite
// ============================================================================

describe.skipIf(!HAS_BINARIES)(
	'HP Engine multi-tenant non-HTTP active triggers E2E (2 n8n instances -> 1 wfrt-rs)',
	() => {
		let wfrtProcess: ChildProcess;
		let port: number;
		let baseUrl: string;
		const adminToken = 'hp-mt-triggers-token-0123456789abcdef0123456789abcdef';

		let tenantA: TenantN8nInstance;
		let tenantB: TenantN8nInstance;
		let redisServer: InProcessRedisStreamsServer;
		let redisPort: number;
		let mqttBroker: InProcessMqttBroker;
		let mqttPort: number;

		beforeAll(async () => {
			port = await getFreePort();
			baseUrl = `http://127.0.0.1:${port}`;
			wfrtProcess = spawn(
				WFRT_BIN,
				[
					'serve',
					'--port',
					String(port),
					'--host',
					'127.0.0.1',
					'--workers',
					'1',
					'--effect-threads',
					'1',
					'--durability',
					'none',
				],
				{
					env: { ...process.env, WFRT_ADMIN_TOKEN: adminToken },
					stdio: 'pipe',
				},
			);

			tenantA = createTenantN8nInstance(baseUrl, adminToken, 'tenant-a');
			tenantB = createTenantN8nInstance(baseUrl, adminToken, 'tenant-b');

			await waitForReady(tenantA.client);

			redisServer = new InProcessRedisStreamsServer();
			redisPort = await redisServer.start();

			mqttBroker = new InProcessMqttBroker();
			mqttPort = await mqttBroker.start();
		}, 15_000);

		afterAll(async () => {
			await redisServer?.stop();
			await mqttBroker?.stop();
			if (wfrtProcess && wfrtProcess.exitCode === null) {
				await new Promise<void>((resolve) => {
					wfrtProcess.once('exit', () => resolve());
					wfrtProcess.kill('SIGTERM');
				});
			}
		});

		it('1. routes n8n trigger mode via TriggerExecutionContextFactory & isolates same workflowId across tenants', async () => {
			const sharedWorkflowId = 'wf-shared-trigger-emit';
			const wfA = createNativeScheduleTriggerWorkflow(sharedWorkflowId, 'SECRET_TENANT_A');
			const wfB = createNativeScheduleTriggerWorkflow(sharedWorkflowId, 'SECRET_TENANT_B');

			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			const getTriggerFnsA = tenantA.triggerContextFactory.getExecuteTriggerFunctions(
				wfA as unknown as IWorkflowDb,
				additionalData,
				'trigger',
				'activate',
				async () => wfA as unknown as IWorkflowDb,
			);
			const getTriggerFnsB = tenantB.triggerContextFactory.getExecuteTriggerFunctions(
				wfB as unknown as IWorkflowDb,
				additionalData,
				'trigger',
				'activate',
				async () => wfB as unknown as IWorkflowDb,
			);

			const workflowObjA = new Workflow({
				id: wfA.id,
				name: wfA.name,
				nodes: wfA.nodes,
				connections: wfA.connections,
				active: true,
				nodeTypes: tenantA.nodeTypes,
			});
			const workflowObjB = new Workflow({
				id: wfB.id,
				name: wfB.name,
				nodes: wfB.nodes,
				connections: wfB.connections,
				active: true,
				nodeTypes: tenantB.nodeTypes,
			});

			const triggerFnsA = getTriggerFnsA(workflowObjA, wfA.nodes[0]);
			const triggerFnsB = getTriggerFnsB(workflowObjB, wfB.nodes[0]);

			const doneA = makeDeferred<IRun | undefined>();
			const doneB = makeDeferred<IRun | undefined>();

			triggerFnsA.emit([[{ json: { msg: 'from-a' } }]], undefined, doneA);
			triggerFnsB.emit([[{ json: { msg: 'from-b' } }]], undefined, doneB);

			const [runA, runB] = await Promise.all([doneA.promise, doneB.promise]);

			expect(runA).toBeDefined();
			expect(runB).toBeDefined();
			expect(runA?.status).toBe('success');
			expect(runB?.status).toBe('success');

			// Verify activeExecutions.getPostExecutePromise was NOT used (HP waitForRun settled donePromise)
			expect(tenantA.activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();
			expect(tenantB.activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();

			const jsonA = extractAllJsonFromRun(runA!.data.resultData.runData);
			const jsonB = extractAllJsonFromRun(runB!.data.resultData.runData);
			expect(jsonA.some((item) => item.tenantTag === 'SECRET_TENANT_A')).toBe(true);
			expect(jsonA.some((item) => item.tenantTag === 'SECRET_TENANT_B')).toBe(false);
			expect(jsonB.some((item) => item.tenantTag === 'SECRET_TENANT_B')).toBe(true);
			expect(jsonB.some((item) => item.tenantTag === 'SECRET_TENANT_A')).toBe(false);

			// Verify direct tryRouteAndRun in trigger mode produces isolated HP execution IDs
			const dataA: IWorkflowExecutionDataProcess = {
				executionMode: 'trigger',
				workflowData: wfA,
				executionData: createRunExecutionData(),
			};
			const dataB: IWorkflowExecutionDataProcess = {
				executionMode: 'trigger',
				workflowData: wfB,
				executionData: createRunExecutionData(),
			};
			const [resA, resB] = await Promise.all([
				tenantA.dispatcher.tryRouteAndRun(dataA),
				tenantB.dispatcher.tryRouteAndRun(dataB),
			]);
			expect(resA).toBeDefined();
			expect(resB).toBeDefined();
			expect(isExecutionIdHp(resA!)).toBe(true);
			expect(isExecutionIdHp(resB!)).toBe(true);

			// Cross-tenant execution read-back must be blocked
			expect(await tenantA.client.getExecution(resB!)).toBeNull();
			expect(await tenantB.client.getExecution(resA!)).toBeNull();
			expect(await tenantA.dispatcher.findOne(resB!)).toBeUndefined();
			expect(await tenantB.dispatcher.findOne(resA!)).toBeUndefined();
		});

		it('2. isolates Kafka active triggers on both shared and separate topics with identical workflowId', async () => {
			const kafka = new InProcessKafkaBroker();
			const sharedWorkflowId = 'wf-kafka-orders';
			const wfA = createNativeScheduleTriggerWorkflow(sharedWorkflowId, 'KAFKA_TENANT_A');
			const wfB = createNativeScheduleTriggerWorkflow(sharedWorkflowId, 'KAFKA_TENANT_B');

			const actA = await tenantA.dispatcher.activateTriggerWorkflow(wfA, {
				triggerId: 'kafka-shared-topic',
				protocol: 'kafka',
				ackMode: 'ack_on_durable_accept',
			});
			const actB = await tenantB.dispatcher.activateTriggerWorkflow(wfB, {
				triggerId: 'kafka-shared-topic',
				protocol: 'kafka',
				ackMode: 'ack_on_durable_accept',
			});
			expect(actA.active).toBe(true);
			expect(actB.active).toBe(true);

			// Both tenants acquire leases for the SAME triggerId in their own tenant namespace
			const leaseA = await tenantA.client.acquireTriggerLease('kafka-shared-topic', 'host-a-1');
			const leaseB = await tenantB.client.acquireTriggerLease('kafka-shared-topic', 'host-b-1');
			expect(leaseA.tenantId).toBe('tenant-a');
			expect(leaseB.tenantId).toBe('tenant-b');

			// Produce to shared topic AND separate tenant-specific topics
			kafka.produce('orders.shared', { msg: 'shared-order-1', orderId: 101 });
			kafka.produce('orders.tenant-a', { msg: 'only-a-order', orderId: 201 });
			kafka.produce('orders.tenant-b', { msg: 'only-b-order', orderId: 301 });

			const consumeAndDispatch = async (
				tenant: TenantN8nInstance,
				wf: IWorkflowBase,
				topics: string[],
				groupId: string,
			): Promise<ExecutionIdHp[]> => {
				const execIds: ExecutionIdHp[] = [];
				for (const topic of topics) {
					const messages = kafka.poll(topic, groupId);
					for (const m of messages) {
						const routed = await tenant.dispatcher.tryRouteAndRun({
							executionMode: 'trigger',
							workflowData: wf,
							executionData: createRunExecutionData({
								resultData: {
									runData: {
										'Schedule Trigger': [
											{
												startTime: Date.now(),
												executionTime: 0,
												executionIndex: 0,
												source: [],
												data: { main: [[{ json: m.value }]] },
											},
										],
									},
								},
							}),
						});
						expect(routed).toBeDefined();
						if (routed && isExecutionIdHp(routed)) {
							execIds.push(routed);
						}
					}
					if (messages.length > 0) {
						kafka.commitOffset(topic, groupId, messages[messages.length - 1].offset + 1);
					}
				}
				return execIds;
			};

			const execIdsA = await consumeAndDispatch(
				tenantA,
				wfA,
				['orders.shared', 'orders.tenant-a'],
				'cg-tenant-a',
			);
			const execIdsB = await consumeAndDispatch(
				tenantB,
				wfB,
				['orders.shared', 'orders.tenant-b'],
				'cg-tenant-b',
			);

			expect(execIdsA).toHaveLength(2);
			expect(execIdsB).toHaveLength(2);
			expect(kafka.getCommittedOffset('orders.shared', 'cg-tenant-a')).toBe(1);
			expect(kafka.getCommittedOffset('orders.shared', 'cg-tenant-b')).toBe(1);

			for (const id of execIdsA) {
				const run = await tenantA.dispatcher.waitForRun(id, 'trigger');
				const json = extractAllJsonFromRun(run.data.resultData.runData);
				expect(json.some((i) => i.tenantTag === 'KAFKA_TENANT_A')).toBe(true);
				expect(json.some((i) => i.tenantTag === 'KAFKA_TENANT_B')).toBe(false);
				expect(await tenantB.client.getExecution(id)).toBeNull();
			}
			for (const id of execIdsB) {
				const run = await tenantB.dispatcher.waitForRun(id, 'trigger');
				const json = extractAllJsonFromRun(run.data.resultData.runData);
				expect(json.some((i) => i.tenantTag === 'KAFKA_TENANT_B')).toBe(true);
				expect(json.some((i) => i.tenantTag === 'KAFKA_TENANT_A')).toBe(false);
				expect(await tenantA.client.getExecution(id)).toBeNull();
			}

			await tenantA.client.releaseTriggerLease('kafka-shared-topic', 'host-a-1');
			await tenantB.client.releaseTriggerLease('kafka-shared-topic', 'host-b-1');
		});

		it('3. isolates RabbitMQ triggers (ack_on_completion) and blocks cross-tenant execution cancel', async () => {
			const rabbit = new InProcessRabbitBroker();
			const fastWfId = 'wf-rabbit-fast';
			const slowWfId = 'wf-rabbit-slow';

			const wfFastA = createNativeScheduleTriggerWorkflow(fastWfId, 'RABBIT_TENANT_A');
			const wfFastB = createNativeScheduleTriggerWorkflow(fastWfId, 'RABBIT_TENANT_B');
			await tenantA.dispatcher.activateTriggerWorkflow(wfFastA, {
				triggerId: 'rmq-orders',
				protocol: 'rabbitmq',
				ackMode: 'ack_on_completion',
			});
			await tenantB.dispatcher.activateTriggerWorkflow(wfFastB, {
				triggerId: 'rmq-orders',
				protocol: 'rabbitmq',
				ackMode: 'ack_on_completion',
			});

			const msgA = rabbit.publish('/vhost-a', 'jobs', { msg: 'rmq-job-a' });
			const msgB = rabbit.publish('/vhost-b', 'jobs', { msg: 'rmq-job-b' });

			const processRabbitQueue = async (
				tenant: TenantN8nInstance,
				wf: IWorkflowBase,
				vhost: string,
			) => {
				const pending = rabbit.consume(vhost, 'jobs');
				expect(pending).toHaveLength(1);
				const msg = pending[0];
				const routed = await tenant.dispatcher.tryRouteAndRun({
					executionMode: 'trigger',
					workflowData: wf,
					executionData: createRunExecutionData(),
				});
				expect(routed).toBeDefined();
				const execId = routed!;
				// ack_on_completion: must remain unacked until execution completes
				expect(msg.acked).toBe(false);
				const run = await tenant.dispatcher.waitForRun(execId, 'trigger');
				expect(run.status).toBe('success');
				rabbit.ack(msg);
				return { execId, run };
			};

			const [outA, outB] = await Promise.all([
				processRabbitQueue(tenantA, wfFastA, '/vhost-a'),
				processRabbitQueue(tenantB, wfFastB, '/vhost-b'),
			]);
			expect(msgA.acked).toBe(true);
			expect(msgB.acked).toBe(true);
			expect(
				extractAllJsonFromRun(outA.run.data.resultData.runData).some(
					(i) => i.tenantTag === 'RABBIT_TENANT_A',
				),
			).toBe(true);
			expect(
				extractAllJsonFromRun(outB.run.data.resultData.runData).some(
					(i) => i.tenantTag === 'RABBIT_TENANT_B',
				),
			).toBe(true);

			// Cross-tenant execution cancel isolation using a long Wait workflow
			const slowWfA = createNativeWaitTriggerWorkflow(slowWfId, 'SLOW_A', 10);
			const slowRouted = await tenantA.dispatcher.tryRouteAndRun({
				executionMode: 'trigger',
				workflowData: slowWfA,
				executionData: createRunExecutionData(),
			});
			expect(slowRouted).toBeDefined();
			const slowExecId = slowRouted!;
			expect(isExecutionIdHp(slowExecId)).toBe(true);

			// Tenant B tries to cancel Tenant A's execution via dispatcher AND raw HTTP
			expect(await tenantB.dispatcher.cancelExecution(slowExecId)).toBe(false);
			const rawCrossCancel = await rawHttpRequest(port, 'POST', `/_admin/cancel/${slowExecId}`, [
				['Authorization', `Bearer ${adminToken}`],
				['X-Tenant-Id', 'tenant-b'],
			]);
			expect([403, 404]).toContain(rawCrossCancel.status);

			// Verify Tenant A's execution is still alive and owned by Tenant A
			const stillOwned = await tenantA.client.getExecution(slowExecId);
			expect(stillOwned).not.toBeNull();
			expect(stillOwned?.status).not.toBe('canceled');

			// Tenant A CAN cancel its own execution
			expect(await tenantA.dispatcher.cancelExecution(slowExecId)).toBe(true);
		});

		it('4. enforces cross-tenant dedup isolation over real TCP Redis Streams (ioredis)', async () => {
			const redisA = new Redis({
				host: '127.0.0.1',
				port: redisPort,
				maxRetriesPerRequest: 1,
				enableReadyCheck: false,
			});
			const redisB = new Redis({
				host: '127.0.0.1',
				port: redisPort,
				maxRetriesPerRequest: 1,
				enableReadyCheck: false,
			});
			try {
				await redisA.xgroup('CREATE', 'events:shared', 'grp-a', '0', 'MKSTREAM');
				await redisB.xgroup('CREATE', 'events:shared', 'grp-b', '0', 'MKSTREAM');

				const streamEntryId = '1700000000000-0';
				await redisA.xadd(
					'events:shared',
					streamEntryId,
					'payload',
					JSON.stringify({ msg: 'dedup-test' }),
				);

				const rawA = (await redisA.call(
					'XREADGROUP',
					'GROUP',
					'grp-a',
					'consumer-a',
					'STREAMS',
					'events:shared',
					'>',
				)) as Array<[string, Array<[string, string[]]>]>;
				const rawB = (await redisB.call(
					'XREADGROUP',
					'GROUP',
					'grp-b',
					'consumer-b',
					'STREAMS',
					'events:shared',
					'>',
				)) as Array<[string, Array<[string, string[]]>]>;

				expect(Array.isArray(rawA)).toBe(true);
				expect(Array.isArray(rawB)).toBe(true);
				const idA = rawA[0][1][0][0];
				const idB = rawB[0][1][0][0];
				expect(idA).toBe(streamEntryId);
				expect(idB).toBe(streamEntryId);

				const sharedDedupKey = `redis:events:shared:${streamEntryId}`;
				const checkDedup = async (tenantId: string, dedupKey: string) => {
					return await rawHttpRequest(
						port,
						'POST',
						'/_admin/triggers/dedup',
						[
							['Authorization', `Bearer ${adminToken}`],
							['X-Tenant-Id', tenantId],
							['Content-Type', 'application/json'],
						],
						JSON.stringify({
							trigger_id: 'redis-stream-trigger',
							dedup_key: dedupKey,
							ttl_ms: 60_000,
						}),
					);
				};

				// 1) Tenant A records dedupKey -> 200 (accepted, not duplicate)
				const firstA = await checkDedup('tenant-a', sharedDedupKey);
				expect(firstA.status).toBe(200);

				// 2) Tenant A re-delivers SAME dedupKey -> 409 Conflict (duplicate!)
				const dupA = await checkDedup('tenant-a', sharedDedupKey);
				expect(dupA.status).toBe(409);

				// 3) Tenant B records the EXACT SAME dedupKey -> 200 (accepted, dedup is tenant-isolated!)
				const firstB = await checkDedup('tenant-b', sharedDedupKey);
				expect(firstB.status).toBe(200);

				await redisA.xack('events:shared', 'grp-a', idA);
				await redisB.xack('events:shared', 'grp-b', idB);
				expect(redisServer.ackedIds).toHaveLength(2);
			} finally {
				redisA.disconnect();
				redisB.disconnect();
			}
		});

		it('5. isolates MQTT 3.1.1 broker triggers, leases, fencing tokens, configs, and heartbeats', async () => {
			const wfId = 'wf-mqtt-sensors';
			const wfA = createNativeScheduleTriggerWorkflow(wfId, 'MQTT_TENANT_A');
			const wfB = createNativeScheduleTriggerWorkflow(wfId, 'MQTT_TENANT_B');

			await tenantA.dispatcher.activateTriggerWorkflow(wfA, {
				triggerId: 'mqtt-shared-id',
				protocol: 'mqtt',
			});
			await tenantB.dispatcher.activateTriggerWorkflow(wfB, {
				triggerId: 'mqtt-shared-id',
				protocol: 'mqtt',
			});

			// Tenant A acquires lease
			const leaseA = await tenantA.client.acquireTriggerLease(
				'mqtt-shared-id',
				'mqtt-owner-a1',
				30_000,
			);
			expect(leaseA.fencingToken).toBeGreaterThanOrEqual(1);

			// Same-tenant second worker CANNOT steal Tenant A's active lease (409 Conflict)
			await expect(
				tenantA.client.acquireTriggerLease('mqtt-shared-id', 'mqtt-owner-a2', 30_000),
			).rejects.toThrow(HpEngineRequestError);

			// Tenant B CAN independently acquire the SAME triggerId in its own tenant namespace
			const leaseB = await tenantB.client.acquireTriggerLease(
				'mqtt-shared-id',
				'mqtt-owner-b1',
				30_000,
			);
			expect(leaseB.tenantId).toBe('tenant-b');

			// Lease listing is strictly tenant-scoped
			const leasesA = await tenantA.client.listTriggerLeases();
			const leasesB = await tenantB.client.listTriggerLeases();
			expect(leasesA.every((l) => l.tenantId === 'tenant-a')).toBe(true);
			expect(leasesB.every((l) => l.tenantId === 'tenant-b')).toBe(true);
			expect(leasesA.some((l) => l.ownerId === 'mqtt-owner-b1')).toBe(false);
			expect(leasesB.some((l) => l.ownerId === 'mqtt-owner-a1')).toBe(false);

			// Cross-tenant release of Tenant A's ownerId from Tenant B must reject with 409 & preserve Tenant A's lease
			await expect(
				tenantB.client.releaseTriggerLease('mqtt-shared-id', 'mqtt-owner-a1'),
			).rejects.toThrow(HpEngineRequestError);
			const leasesAAfter = await tenantA.client.listTriggerLeases();
			expect(
				leasesAAfter.some((l) => l.triggerId === 'mqtt-shared-id' && l.ownerId === 'mqtt-owner-a1'),
			).toBe(true);

			// Stale fencing token ingest must be rejected
			await expect(
				tenantA.client.ingestTriggerEvents({
					triggerId: 'mqtt-shared-id',
					ownerId: 'mqtt-owner-a1',
					fencingToken: leaseA.fencingToken + 999,
					workflowId: wfId,
					events: [{ dedupKey: 'mqtt:stale:1', payload: { msg: 'stale' } }],
				}),
			).rejects.toThrow(HpEngineRequestError);

			// Heartbeat succeeds for legitimate lease holder
			const hbA = await tenantA.client.sendTriggerHeartbeat({
				triggerId: 'mqtt-shared-id',
				ownerId: 'mqtt-owner-a1',
				fencingToken: leaseA.fencingToken,
				connected: true,
				lag: 0,
				inflight: 0,
			});
			expect(hbA.action).toBe('continue');

			// Real TCP MQTT 3.1.1 publish -> subscribe -> dispatch for both tenants
			const subA = new SimpleMqttClient();
			const subB = new SimpleMqttClient();
			const pub = new SimpleMqttClient();
			await Promise.all([
				subA.connect(mqttPort, 'client-a'),
				subB.connect(mqttPort, 'client-b'),
				pub.connect(mqttPort, 'publisher'),
			]);

			try {
				const receivedA: string[] = [];
				const receivedB: string[] = [];
				await subA.subscribe('sensors/shared', (p) => receivedA.push(p));
				await subA.subscribe('sensors/tenant-a', (p) => receivedA.push(p));
				await subB.subscribe('sensors/shared', (p) => receivedB.push(p));
				await subB.subscribe('sensors/tenant-b', (p) => receivedB.push(p));

				pub.publish('sensors/shared', JSON.stringify({ msg: 'temp-22c' }));
				pub.publish('sensors/tenant-a', JSON.stringify({ msg: 'a-private' }));
				pub.publish('sensors/tenant-b', JSON.stringify({ msg: 'b-private' }));

				await new Promise((r) => setTimeout(r, 80));
				expect(receivedA).toHaveLength(2);
				expect(receivedB).toHaveLength(2);

				const runA = await tenantA.dispatcher.tryRouteAndRun({
					executionMode: 'trigger',
					workflowData: wfA,
					executionData: createRunExecutionData(),
				});
				const runB = await tenantB.dispatcher.tryRouteAndRun({
					executionMode: 'trigger',
					workflowData: wfB,
					executionData: createRunExecutionData(),
				});
				expect(runA).toBeDefined();
				expect(runB).toBeDefined();

				// Config isolation: Tenant B deleting its own 'mqtt-shared-id' config must NOT delete Tenant A's
				expect(await tenantB.client.deleteTriggerConfig('mqtt-shared-id')).toBe(true);
				expect(await tenantA.client.getTriggerConfig('mqtt-shared-id')).not.toBeNull();
				expect(await tenantB.client.getTriggerConfig('mqtt-shared-id')).toBeNull();
			} finally {
				subA.disconnect();
				subB.disconnect();
				pub.disconnect();
				await tenantA.client.releaseTriggerLease('mqtt-shared-id', 'mqtt-owner-a1');
				await tenantB.client.releaseTriggerLease('mqtt-shared-id', 'mqtt-owner-b1');
			}
		});

		it('6. falls back to n8n for non-native broker trigger node types and isolates deactivation', async () => {
			const brokerTypes: Array<{
				nodeType:
					| 'n8n-nodes-base.kafkaTrigger'
					| 'n8n-nodes-base.rabbitmqTrigger'
					| 'n8n-nodes-base.mqttTrigger'
					| 'n8n-nodes-base.redisTrigger';
				protocol: HpTriggerBrokerProtocol;
			}> = [
				{ nodeType: 'n8n-nodes-base.kafkaTrigger', protocol: 'kafka' },
				{ nodeType: 'n8n-nodes-base.rabbitmqTrigger', protocol: 'rabbitmq' },
				{ nodeType: 'n8n-nodes-base.mqttTrigger', protocol: 'mqtt' },
				{ nodeType: 'n8n-nodes-base.redisTrigger', protocol: 'redis-streams' },
			];

			for (const { nodeType, protocol } of brokerTypes) {
				const wf = createBrokerTriggerWorkflow(`wf-fallback-${protocol}`, nodeType);
				const activated = await tenantA.dispatcher.activateTriggerWorkflow(wf, {
					triggerId: `fallback-${protocol}`,
					protocol,
				});
				expect(activated.active).toBe(false);

				const routed = await tenantA.dispatcher.tryRouteAndRun({
					executionMode: 'trigger',
					workflowData: wf,
					executionData: createRunExecutionData(),
				});
				expect(routed).toBeUndefined();
			}

			// Verify deactivating a native trigger workflow on Tenant A leaves Tenant B's active trigger working
			const sharedDeactWfId = 'wf-deact-isolation';
			const wfB = createNativeScheduleTriggerWorkflow(sharedDeactWfId, 'DEACT_B');
			await tenantA.dispatcher.activateTriggerWorkflow(
				createNativeScheduleTriggerWorkflow(sharedDeactWfId, 'DEACT_A'),
				{ triggerId: 'deact-trig', protocol: 'kafka' },
			);
			await tenantB.dispatcher.activateTriggerWorkflow(wfB, {
				triggerId: 'deact-trig',
				protocol: 'kafka',
			});

			await tenantA.dispatcher.deactivateTriggerWorkflow(sharedDeactWfId, 'deact-trig');

			// Tenant A's config is removed, while Tenant B's config and workflow remain active
			expect(await tenantA.client.getTriggerConfig('deact-trig')).toBeNull();
			expect(await tenantB.client.getTriggerConfig('deact-trig')).not.toBeNull();
			const routedB = await tenantB.dispatcher.tryRouteAndRun({
				executionMode: 'trigger',
				workflowData: wfB,
				executionData: createRunExecutionData(),
			});
			expect(routedB).toBeDefined();
		});

		it('7. enforces wfrt-rs server-side trigger isolation with identical raw workflowId (no n8n ID hashing)', async () => {
			// Compile workflows with no n8n-side tenant ID prefix so wfrt-rs receives the exact same raw workflowId.
			const rawCompiler = createTenantN8nInstance(baseUrl, adminToken, '');
			const rawWfId = 'raw-shared-trigger-wf';
			const triggerId = 'raw-shared-trigger-id';

			const defaultWf = createNativeScheduleTriggerWorkflow(rawWfId, 'DEFAULT_TENANT_CANARY');
			const wfA = createNativeScheduleTriggerWorkflow(rawWfId, 'RAW_TENANT_A');
			const wfB = createNativeScheduleTriggerWorkflow(rawWfId, 'RAW_TENANT_B');

			const [{ wfbc: wfbcDefault }, { wfbc: wfbcA }, { wfbc: wfbcB }] = await Promise.all([
				rawCompiler.client.compileWorkflow(defaultWf),
				rawCompiler.client.compileWorkflow(wfA),
				rawCompiler.client.compileWorkflow(wfB),
			]);

			// Deploy the same raw workflowId under default, tenant-a, and tenant-b.
			const defaultTenant = createTenantN8nInstance(baseUrl, adminToken, 'default');
			await defaultTenant.client.deployWorkflow(rawWfId, wfbcDefault);
			await defaultTenant.client.setWorkflowActive(rawWfId, true);

			await tenantA.client.deployWorkflow(rawWfId, wfbcA);
			await tenantA.client.setWorkflowActive(rawWfId, true);

			await tenantB.client.deployWorkflow(rawWfId, wfbcB);
			await tenantB.client.setWorkflowActive(rawWfId, true);

			// Register trigger config for both tenants with the same raw workflowId and triggerId.
			const putRawConfig = async (tenantId: string) =>
				await rawHttpRequest(
					port,
					'PUT',
					`/_admin/triggers/config/${encodeURIComponent(triggerId)}`,
					[
						['Authorization', `Bearer ${adminToken}`],
						['X-Tenant-Id', tenantId],
						['Content-Type', 'application/json'],
					],
					JSON.stringify({
						workflow_id: rawWfId,
						protocol: 'kafka',
						ack_mode: 'ack_on_durable_accept',
						enabled: true,
					}),
				);

			expect((await putRawConfig('tenant-a')).status).toBe(200);
			expect((await putRawConfig('tenant-b')).status).toBe(200);

			const leaseA = await tenantA.client.acquireTriggerLease(triggerId, 'raw-owner-a');
			const leaseB = await tenantB.client.acquireTriggerLease(triggerId, 'raw-owner-b');

			try {
				const ingestRaw = async (
					tenantId: string,
					ownerId: string,
					fencingToken: number,
					events: Array<{
						dedup_key: string;
						payload: Record<string, unknown>;
						execution_id?: string;
					}>,
				) =>
					await rawHttpRequest(
						port,
						'POST',
						'/_admin/triggers/ingest',
						[
							['Authorization', `Bearer ${adminToken}`],
							['X-Tenant-Id', tenantId],
							['Content-Type', 'application/json'],
						],
						JSON.stringify({
							trigger_id: triggerId,
							owner_id: ownerId,
							fencing_token: fencingToken,
							workflow_id: rawWfId,
							events,
						}),
					);

				const resA = await ingestRaw('tenant-a', 'raw-owner-a', leaseA.fencingToken, [
					{ dedup_key: 'raw-iso:1', payload: { msg: 'for-a' } },
				]);
				const resB = await ingestRaw('tenant-b', 'raw-owner-b', leaseB.fencingToken, [
					{ dedup_key: 'raw-iso:1', payload: { msg: 'for-b' } },
				]);

				expect(resA.status).toBe(202);
				expect(resB.status).toBe(202);

				const bodyA = JSON.parse(resA.body) as {
					accepted: number;
					results: Array<{ execution_id: string }>;
				};
				const bodyB = JSON.parse(resB.body) as {
					accepted: number;
					results: Array<{ execution_id: string }>;
				};
				expect(bodyA.accepted).toBe(1);
				expect(bodyB.accepted).toBe(1);

				const execIdA = bodyA.results[0].execution_id;
				const execIdB = bodyB.results[0].execution_id;

				const waitA = await tenantA.client.waitExecution(execIdA, 5_000);
				const waitB = await tenantB.client.waitExecution(execIdB, 5_000);
				expect(waitA.timedOut).toBe(false);
				expect(waitA.outcome?.status).toBe('success');
				expect(waitB.timedOut).toBe(false);
				expect(waitB.outcome?.status).toBe('success');

				const recA = await tenantA.client.getExecution(execIdA);
				const recB = await tenantB.client.getExecution(execIdB);
				expect(recA).not.toBeNull();
				expect(recB).not.toBeNull();
				expect(recA?.workflowId).toBe(rawWfId);
				expect(recB?.workflowId).toBe(rawWfId);
				expect(recA?.tenantId).toBe('tenant-a');
				expect(recB?.tenantId).toBe('tenant-b');

				const stepsA = JSON.stringify(recA?.steps ?? []);
				const stepsB = JSON.stringify(recB?.steps ?? []);
				expect(stepsA).toContain('RAW_TENANT_A');
				expect(stepsA).not.toContain('RAW_TENANT_B');
				expect(stepsA).not.toContain('DEFAULT_TENANT_CANARY');
				expect(stepsB).toContain('RAW_TENANT_B');
				expect(stepsB).not.toContain('RAW_TENANT_A');
				expect(stepsB).not.toContain('DEFAULT_TENANT_CANARY');

				// Cross-tenant execution_id collision returns 409 without leaking tenant info.
				const collidedExecId = 'trig-cross-tenant-collision-id';
				const firstCollisionRes = await ingestRaw('tenant-a', 'raw-owner-a', leaseA.fencingToken, [
					{
						dedup_key: 'raw-collision:a',
						payload: { msg: 'owner-a' },
						execution_id: collidedExecId,
					},
				]);
				expect(firstCollisionRes.status).toBe(202);

				const crossCollisionRes = await ingestRaw('tenant-b', 'raw-owner-b', leaseB.fencingToken, [
					{
						dedup_key: 'raw-collision:b',
						payload: { msg: 'owner-b' },
						execution_id: collidedExecId,
					},
				]);
				expect(crossCollisionRes.status).toBe(409);
				expect(crossCollisionRes.body).not.toContain('tenant-a');
				expect(crossCollisionRes.body).not.toContain('RAW_TENANT_A');

				// Verify Tenant A's execution record is intact and still owned by Tenant A.
				const collidedWaitA = await tenantA.client.waitExecution(collidedExecId, 5_000);
				expect(collidedWaitA.timedOut).toBe(false);
				expect(collidedWaitA.outcome?.status).toBe('success');
				const collidedRecA = await tenantA.client.getExecution(collidedExecId);
				expect(collidedRecA?.tenantId).toBe('tenant-a');
				expect(JSON.stringify(collidedRecA?.steps ?? [])).toContain('RAW_TENANT_A');
				expect(await tenantB.client.getExecution(collidedExecId)).toBeNull();

				// Cross-tenant /_admin/executions/:id/wait cannot observe another tenant's trigger completion
				// (both already-completed and in-flight trigger executions).
				const crossWaitCompleted = await rawHttpRequest(
					port,
					'GET',
					`/_admin/executions/${encodeURIComponent(execIdA)}/wait?timeout_ms=1000`,
					[
						['Authorization', `Bearer ${adminToken}`],
						['X-Tenant-Id', 'tenant-b'],
					],
				);
				expect([403, 404]).toContain(crossWaitCompleted.status);
				expect(crossWaitCompleted.body).not.toContain('tenant-a');
				expect(crossWaitCompleted.body).not.toContain('RAW_TENANT_A');

				const slowRawWfId = 'raw-slow-trigger-wait-wf';
				const slowTriggerId = 'raw-slow-trigger-id';
				const slowWfA = createNativeWaitTriggerWorkflow(slowRawWfId, 'SLOW_RAW_A', 10);
				const { wfbc: slowWfbcA } = await rawCompiler.client.compileWorkflow(slowWfA);
				await tenantA.client.deployWorkflow(slowRawWfId, slowWfbcA);
				await tenantA.client.setWorkflowActive(slowRawWfId, true);
				const putSlowConfig = await rawHttpRequest(
					port,
					'PUT',
					`/_admin/triggers/config/${encodeURIComponent(slowTriggerId)}`,
					[
						['Authorization', `Bearer ${adminToken}`],
						['X-Tenant-Id', 'tenant-a'],
						['Content-Type', 'application/json'],
					],
					JSON.stringify({
						workflow_id: slowRawWfId,
						protocol: 'kafka',
						ack_mode: 'ack_on_durable_accept',
						enabled: true,
					}),
				);
				expect(putSlowConfig.status).toBe(200);
				const slowLeaseA = await tenantA.client.acquireTriggerLease(
					slowTriggerId,
					'raw-slow-owner-a',
				);

				try {
					const slowIngestRes = await rawHttpRequest(
						port,
						'POST',
						'/_admin/triggers/ingest',
						[
							['Authorization', `Bearer ${adminToken}`],
							['X-Tenant-Id', 'tenant-a'],
							['Content-Type', 'application/json'],
						],
						JSON.stringify({
							trigger_id: slowTriggerId,
							owner_id: 'raw-slow-owner-a',
							fencing_token: slowLeaseA.fencingToken,
							workflow_id: slowRawWfId,
							events: [{ dedup_key: 'raw-slow:1', payload: { msg: 'in-flight' } }],
						}),
					);
					expect(slowIngestRes.status).toBe(202);
					const slowExecIdA = (
						JSON.parse(slowIngestRes.body) as { results: Array<{ execution_id: string }> }
					).results[0].execution_id;

					const crossWaitInFlight = await rawHttpRequest(
						port,
						'GET',
						`/_admin/executions/${encodeURIComponent(slowExecIdA)}/wait?timeout_ms=1000`,
						[
							['Authorization', `Bearer ${adminToken}`],
							['X-Tenant-Id', 'tenant-b'],
						],
					);
					expect([403, 404]).toContain(crossWaitInFlight.status);
					expect(crossWaitInFlight.body).not.toContain('tenant-a');
					expect(crossWaitInFlight.body).not.toContain('SLOW_RAW_A');

					await tenantA.client.cancelExecution(slowExecIdA);
				} finally {
					await tenantA.client.releaseTriggerLease(slowTriggerId, 'raw-slow-owner-a');
				}
			} finally {
				await tenantA.client.releaseTriggerLease(triggerId, 'raw-owner-a');
				await tenantB.client.releaseTriggerLease(triggerId, 'raw-owner-b');
			}
		});
	},
);
