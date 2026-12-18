import { Logger } from '@n8n/backend-common';
import { EngineConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { INodeProperties, INodeType, INodeTypeDescription, IWorkflowBase } from 'n8n-workflow';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

import { NodeTypes } from '@/node-types';

import type {
	HpCompatibilityMode,
	HpCustomNodeCompatibilityReport,
	HpCustomNodeInput,
	HpCustomNodeStyle,
	HpNodeCompatibilityReport,
	HpNodeCompatibilityStatus,
	HpWorkflowCompatibilityReport,
} from './hp-engine.types';

const MAX_CHECK_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_CHECK_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 256;

const CORE_NATIVE_BUILTIN_NODES: ReadonlySet<string> = new Set([
	'n8n-nodes-base.manualTrigger',
	'n8n-nodes-base.webhook',
	'n8n-nodes-base.scheduleTrigger',
	'n8n-nodes-base.cron',
	'n8n-nodes-base.interval',
	'n8n-nodes-base.n8nTrigger',
	'n8n-nodes-base.errorTrigger',
	'n8n-nodes-base.executeWorkflowTrigger',
	'n8n-nodes-base.noOp',
	'n8n-nodes-base.set',
	'n8n-nodes-base.if',
	'n8n-nodes-base.switch',
	'n8n-nodes-base.code',
	'n8n-nodes-base.function',
	'n8n-nodes-base.functionItem',
	'n8n-nodes-base.merge',
	'n8n-nodes-base.compareDatasets',
	'n8n-nodes-base.filter',
	'n8n-nodes-base.splitInBatches',
	'n8n-nodes-base.limit',
	'n8n-nodes-base.sort',
	'n8n-nodes-base.splitOut',
	'n8n-nodes-base.renameKeys',
	'n8n-nodes-base.itemLists',
	'n8n-nodes-base.aggregate',
	'n8n-nodes-base.removeDuplicates',
	'n8n-nodes-base.summarize',
	'n8n-nodes-base.httpRequest',
	'n8n-nodes-base.wait',
	'n8n-nodes-base.form',
	'n8n-nodes-base.postgres',
	'n8n-nodes-base.mySql',
	'n8n-nodes-base.microsoftSql',
	'n8n-nodes-base.snowflake',
	'n8n-nodes-base.stopAndError',
	'n8n-nodes-base.executionData',
	'n8n-nodes-base.emailSend',
	'n8n-nodes-base.executeWorkflow',
	'n8n-nodes-base.dateTime',
	'n8n-nodes-base.crypto',
	'n8n-nodes-base.respondToWebhook',
	'n8n-nodes-base.html',
	'n8n-nodes-base.stickyNote',
	'n8n-nodes-base.timeSaved',
]);

function isValidMode(value: unknown): value is HpCompatibilityMode {
	return value === 'native' || value === 'fallback' || value === 'unsupported';
}

function isValidNodeStatus(value: unknown): value is HpNodeCompatibilityStatus {
	return (
		value === 'native' ||
		value === 'fallback' ||
		value === 'unknown_custom_node' ||
		value === 'error'
	);
}

function parseCheckJsonOutput(raw: string): HpWorkflowCompatibilityReport {
	const parsed: unknown = JSON.parse(raw);
	if (!isRecord(parsed)) {
		throw new Error('wfc-rs check JSON output must be an object');
	}

	if (
		typeof parsed.compilable !== 'boolean' ||
		typeof parsed.native !== 'boolean' ||
		!isValidMode(parsed.mode)
	) {
		throw new Error('wfc-rs check JSON output is missing required compatibility fields');
	}

	const fallbackNodes = Array.isArray(parsed.fallback_nodes)
		? parsed.fallback_nodes.filter((entry): entry is string => typeof entry === 'string')
		: [];

	const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
	const nodes: HpNodeCompatibilityReport[] = rawNodes.map((entry, idx) => {
		if (!isRecord(entry)) {
			throw new Error(`wfc-rs check JSON nodes[${idx}] must be an object`);
		}
		if (
			typeof entry.name !== 'string' ||
			typeof entry.type !== 'string' ||
			!isValidNodeStatus(entry.status)
		) {
			throw new Error(`wfc-rs check JSON nodes[${idx}] has invalid fields`);
		}
		return {
			name: entry.name,
			type: entry.type,
			typeVersion: typeof entry.typeVersion === 'number' ? entry.typeVersion : null,
			status: entry.status,
			reason: typeof entry.reason === 'string' ? entry.reason : null,
			details: typeof entry.details === 'string' ? entry.details : null,
		};
	});

	return {
		compilable: parsed.compilable,
		native: parsed.native,
		mode: parsed.mode,
		fallbackNodes,
		nodes,
		...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
	};
}

/**
 * Node types whose state lives in this n8n instance, so wfrt-rs cannot run them.
 * Data tables and the n8n API node are not listed: wfrt-rs runs them natively
 * against this instance's public API with the n8nApi credential named by
 * N8N_HP_ENGINE_N8N_API_CREDENTIAL_ID (attached in HpEngineClient on deploy).
 * Sub-workflow calls stay here until wfrt-rs deploys the called workflows too.
 */
const N8N_INSTANCE_BOUND_NODE_TYPES = new Set([
	'n8n-nodes-base.executeWorkflow',
	'n8n-nodes-base.evaluation',
	'@n8n/n8n-nodes-langchain.toolWorkflow',
]);

function isNodeTypeWrapper(input: HpCustomNodeInput): input is INodeType {
	return 'description' in input && isRecord(input.description);
}

function hasDeclarativeJsHooks(routing: unknown): boolean {
	if (!isRecord(routing)) return false;
	const hasFn = (val: unknown): boolean =>
		typeof val === 'function' ||
		(Array.isArray(val) && val.some((entry) => typeof entry === 'function'));
	const send = isRecord(routing.send) ? routing.send : undefined;
	const output = isRecord(routing.output) ? routing.output : undefined;
	return hasFn(send?.preSend) || hasFn(output?.postReceive);
}

function inspectDeclarativeRouting(description: INodeTypeDescription): {
	isDeclarative: boolean;
	hasJsHooks: boolean;
} {
	let isDeclarative = Boolean(
		description.requestDefaults &&
			(typeof description.requestDefaults.baseURL === 'string' ||
				typeof description.requestDefaults.url === 'string'),
	);
	let hasJsHooks = false;

	const properties: INodeProperties[] = Array.isArray(description.properties)
		? description.properties
		: [];
	for (const prop of properties) {
		if (prop.routing && isRecord(prop.routing)) {
			isDeclarative = true;
			if (hasDeclarativeJsHooks(prop.routing)) hasJsHooks = true;
		}
		if (Array.isArray(prop.options)) {
			for (const opt of prop.options) {
				if (isRecord(opt) && isRecord(opt.routing)) {
					isDeclarative = true;
					if (hasDeclarativeJsHooks(opt.routing)) hasJsHooks = true;
				}
			}
		}
	}

	return { isDeclarative, hasJsHooks };
}

function isBuiltInNodeType(nodeType: string): boolean {
	return nodeType.startsWith('n8n-nodes-base.') || nodeType.startsWith('@n8n/');
}

/**
 * Checks whether a workflow or custom node can run natively on the HP Engine (`wfrt-rs`)
 * or must fall back to n8n.
 */
@Service()
export class HpEngineCompatibilityService {
	private readonly reportCache = new Map<string, HpWorkflowCompatibilityReport>();

	constructor(
		private readonly engineConfig: EngineConfig,
		private readonly nodeTypes: NodeTypes,
		private readonly logger: Logger,
	) {}

	/**
	 * Runs `wfc-rs check - --json` against a workflow and caches the result by content hash.
	 */
	async checkWorkflow(
		workflowData: IWorkflowBase,
		options?: { installedNodes?: readonly string[]; wfcBinaryPath?: string; timeoutMs?: number },
	): Promise<HpWorkflowCompatibilityReport> {
		const binaryPath = options?.wfcBinaryPath ?? this.engineConfig.hpEngineWfcBinaryPath;
		if (!binaryPath) {
			return {
				compilable: false,
				native: false,
				mode: 'unsupported',
				fallbackNodes: [],
				nodes: [],
				error: 'N8N_HP_ENGINE_WFC_BINARY_PATH is not configured',
			};
		}

		const installedNodes =
			options?.installedNodes ?? this.resolveInstalledCustomNodes(workflowData);
		const payload = JSON.stringify({
			id: workflowData.id,
			name: workflowData.name,
			nodes: workflowData.nodes,
			connections: workflowData.connections,
			settings: workflowData.settings ?? {},
		});

		if (Buffer.byteLength(payload, 'utf8') > MAX_CHECK_INPUT_BYTES) {
			throw new Error(`Workflow JSON exceeds maximum size of ${MAX_CHECK_INPUT_BYTES} bytes`);
		}

		const cacheKey = createHash('sha256')
			.update(binaryPath)
			.update('\0')
			.update(installedNodes.join(','))
			.update('\0')
			.update(payload)
			.digest('hex');

		const cached = this.reportCache.get(cacheKey);
		if (cached) return cached;

		const timeoutMs = options?.timeoutMs ?? this.engineConfig.hpEngineTimeoutMs;
		const args = ['check', '-', '--json'];
		if (installedNodes.length > 0) {
			args.push(`--installed-nodes=${installedNodes.join(',')}`);
		}

		const report = await this.invokeWfcCheck(binaryPath, args, payload, timeoutMs);

		if (this.reportCache.size >= MAX_CACHE_ENTRIES) {
			const oldest = this.reportCache.keys().next().value;
			if (oldest !== undefined) this.reportCache.delete(oldest);
		}
		this.reportCache.set(cacheKey, report);

		return report;
	}

	/**
	 * Decides if a workflow should route to `wfrt-rs` (`native` only) or fall back to n8n.
	 * Fails open to n8n if `wfc-rs check` cannot run.
	 */
	/**
	 * The workflow without display-only parameters (`notice` fields). n8n fills every parameter
	 * with its default when it runs a webhook, notices included; wfc-rs does not know them and
	 * would send the whole node, and its AI cluster, back to n8n.
	 */
	withoutDisplayOnlyParameters<T extends IWorkflowBase>(workflowData: T): T {
		let changed = false;
		const nodes = workflowData.nodes.map((node) => {
			let properties: INodeProperties[];
			try {
				properties = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion).description
					.properties;
			} catch {
				return node;
			}
			const notices = properties
				.filter((p) => p.type === 'notice' && node.parameters && p.name in node.parameters)
				.map((p) => p.name);
			if (notices.length === 0) return node;
			changed = true;
			const parameters = { ...node.parameters };
			for (const name of notices) delete parameters[name];
			return { ...node, parameters };
		});
		return changed ? { ...workflowData, nodes } : workflowData;
	}

	async shouldRouteToHpEngine(
		workflowData: IWorkflowBase,
		options?: { installedNodes?: readonly string[] },
	): Promise<{ route: boolean; report: HpWorkflowCompatibilityReport }> {
		// Nodes that need state wfrt-rs cannot reach (other workflows, evaluations) keep the
		// run on n8n even when wfc-rs reports the node as native.
		const instanceBoundNodes = workflowData.nodes
			.filter((node) => !node.disabled && N8N_INSTANCE_BOUND_NODE_TYPES.has(node.type))
			.map((node) => node.name);
		if (instanceBoundNodes.length > 0) {
			return {
				route: false,
				report: {
					compilable: false,
					native: false,
					mode: 'fallback',
					fallbackNodes: instanceBoundNodes,
					nodes: [],
				},
			};
		}

		try {
			const report = await this.checkWorkflow(workflowData, options);
			const route = report.compilable && report.native && report.mode === 'native';
			return { route, report };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.logger.warn('HP Engine compatibility check failed; falling back to n8n', {
				workflowId: workflowData.id,
				error: message,
			});
			return {
				route: false,
				report: {
					compilable: false,
					native: false,
					mode: 'fallback',
					fallbackNodes: [],
					nodes: [],
					error: message,
				},
			};
		}
	}

	/**
	 * Synchronous pre-flight compatibility check for a loaded custom/community node definition.
	 */
	checkCustomNode(
		nodeDef: HpCustomNodeInput,
		options?: { installed?: boolean },
	): HpCustomNodeCompatibilityReport {
		const installed = options?.installed ?? true;
		const wrapper = isNodeTypeWrapper(nodeDef) ? nodeDef : undefined;
		const description: INodeTypeDescription = wrapper
			? wrapper.description
			: (nodeDef as INodeTypeDescription);

		const nodeType = typeof description.name === 'string' ? description.name.trim() : '';
		if (!nodeType) {
			return {
				nodeType: '',
				compilable: false,
				native: false,
				mode: 'unsupported',
				style: 'unknown',
				reasons: ['missing_node_name'],
				details: 'NodeTypeDescription is missing a valid non-empty name.',
			};
		}

		if (isBuiltInNodeType(nodeType)) {
			if (CORE_NATIVE_BUILTIN_NODES.has(nodeType)) {
				return {
					nodeType,
					compilable: true,
					native: true,
					mode: 'native',
					style: 'built-in',
					reasons: [],
					details: `Built-in node '${nodeType}' is natively compiled by wfc-rs.`,
				};
			}
			return {
				nodeType,
				compilable: true,
				native: false,
				mode: 'fallback',
				style: 'built-in',
				reasons: ['built_in_requires_workflow_check'],
				details: `Built-in node '${nodeType}' is not in the core native set; verify with checkWorkflow().`,
			};
		}

		const hasImperativeExecute = typeof wrapper?.execute === 'function';
		const hasImperativeTrigger =
			typeof wrapper?.trigger === 'function' ||
			typeof wrapper?.webhook === 'function' ||
			typeof wrapper?.poll === 'function';
		const hasSupplyData = typeof wrapper?.supplyData === 'function';
		const isTrigger =
			(Array.isArray(description.group) && description.group.includes('trigger')) ||
			Boolean(description.polling) ||
			(Array.isArray(description.webhooks) && description.webhooks.length > 0) ||
			hasImperativeTrigger;
		const hasMethods = isRecord(wrapper?.methods) && Object.keys(wrapper.methods).length > 0;

		const { isDeclarative, hasJsHooks } = inspectDeclarativeRouting(description);
		const hasImperative = hasImperativeExecute || hasImperativeTrigger || hasSupplyData;

		const style: HpCustomNodeStyle = isTrigger
			? 'trigger'
			: hasImperative
				? 'imperative'
				: isDeclarative
					? 'declarative'
					: 'unknown';

		if (!installed) {
			return {
				nodeType,
				compilable: false,
				native: false,
				mode: 'unsupported',
				style,
				reasons: ['custom_node_not_installed'],
				details: `Custom node '${nodeType}' is not installed in n8n and cannot run natively in wfrt-rs.`,
			};
		}

		if (!hasImperative && !isDeclarative && !isTrigger) {
			return {
				nodeType,
				compilable: false,
				native: false,
				mode: 'unsupported',
				style: 'unknown',
				reasons: ['no_execution_implementation'],
				details: `Node '${nodeType}' defines neither declarative routing nor an imperative execution method.`,
			};
		}

		const reasons: string[] = [];
		if (isTrigger) reasons.push('custom_trigger_node');
		if (hasImperativeExecute) reasons.push('imperative_custom_node');
		if (hasSupplyData) reasons.push('custom_supply_data_node');
		if (isDeclarative) {
			reasons.push('declarative_custom_node');
			if (hasJsHooks) reasons.push('declarative_js_hooks');
		}
		if (hasMethods) reasons.push('dynamic_node_methods');

		return {
			nodeType,
			compilable: true,
			native: false,
			mode: 'fallback',
			style,
			reasons,
			details: `Custom node '${nodeType}' must fall back to n8n.`,
		};
	}

	clearCache(): void {
		this.reportCache.clear();
	}

	private resolveInstalledCustomNodes(workflowData: IWorkflowBase): string[] {
		const installed = new Set<string>();
		for (const node of workflowData.nodes) {
			if (isBuiltInNodeType(node.type)) continue;
			try {
				// getByName throws for unknown node types.
				this.nodeTypes.getByName(node.type);
				installed.add(node.type);
			} catch {
				// Ignore registry lookup errors and let wfc-rs report the node as unknown.
			}
		}
		return [...installed].sort();
	}

	private invokeWfcCheck(
		binaryPath: string,
		args: string[],
		payload: string,
		timeoutMs: number,
	): Promise<HpWorkflowCompatibilityReport> {
		return new Promise((resolve, reject) => {
			const child = spawn(binaryPath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
			const stdoutChunks: Buffer[] = [];
			const stderrChunks: Buffer[] = [];
			let stdoutBytes = 0;
			let stderrBytes = 0;
			let settled = false;

			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				child.kill('SIGKILL');
				reject(new Error(`wfc-rs check timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			timer.unref?.();

			const finish = (err?: Error, exitCode: number | null = null) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (err) {
					reject(err);
					return;
				}
				const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
				const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
				if (exitCode !== 0) {
					reject(new Error(`wfc-rs check failed (${String(exitCode)}): ${stderr || stdout}`));
					return;
				}
				try {
					resolve(parseCheckJsonOutput(stdout));
				} catch (parseErr) {
					reject(parseErr instanceof Error ? parseErr : new Error(String(parseErr)));
				}
			};

			child.stdout.on('data', (chunk: Buffer) => {
				stdoutBytes += chunk.length;
				if (stdoutBytes > MAX_CHECK_OUTPUT_BYTES) {
					child.kill('SIGKILL');
					finish(new Error('wfc-rs check stdout exceeded maximum buffer size'));
					return;
				}
				stdoutChunks.push(chunk);
			});

			child.stderr.on('data', (chunk: Buffer) => {
				stderrBytes += chunk.length;
				if (stderrBytes <= MAX_CHECK_OUTPUT_BYTES) {
					stderrChunks.push(chunk);
				}
			});

			child.on('error', (err) => {
				finish(new Error(`Failed to spawn wfc-rs at '${binaryPath}': ${err.message}`));
			});

			child.on('close', (code) => {
				finish(undefined, code);
			});

			child.stdin.on('error', () => {
				// Ignore EPIPE when child exits before consuming stdin.
			});
			child.stdin.end(payload, 'utf8');
		});
	}
}
