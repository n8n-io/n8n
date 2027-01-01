import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecord } from '@n8n/utils/is-record';

import type { LoadedNode } from './node-loader.js';

// The tests run the TypeScript source, the published package runs the compiled JavaScript
const currentFile = fileURLToPath(import.meta.url);
// The permission model compares real paths, so a path through a symbolic link would be denied
const LOADER_PATH = fs.realpathSync(
	path.join(path.dirname(currentFile), `node-loader${path.extname(currentFile)}`),
);
const LOAD_TIMEOUT_MS = 30_000;
const USABLE_AS_TOOL_RULE = '@n8n/community-nodes/node-usable-as-tool';

export type DescriptionProblem = {
	readonly file: string;
	readonly rule: string;
	readonly message: string;
};

/** Node.js versions without `--allow-net` do not block network access in the permission model */
export const canLoadNodes = (): boolean => process.allowedNodeEnvironmentFlags.has('--allow-net');

const toLoadedNode = (value: unknown): LoadedNode | null => {
	if (!isRecord(value) || typeof value.file !== 'string') return null;
	if (typeof value.error === 'string') return { file: value.file, error: value.error };
	if (typeof value.className !== 'string') return null;
	return { file: value.file, className: value.className, description: value.description };
};

/**
 * Loads the node files in a child process that can only read the package
 * directory, and cannot write files, use the network or start processes.
 */
export const loadNodes = async (
	packageDir: string,
	files: readonly string[],
	timeoutMs = LOAD_TIMEOUT_MS,
) =>
	await new Promise<LoadedNode[]>((resolve, reject) => {
		const realPackageDir = fs.realpathSync(packageDir);
		const child = fork(LOADER_PATH, [realPackageDir, ...files], {
			cwd: realPackageDir,
			execArgv: [
				'--permission',
				`--allow-fs-read=${realPackageDir}`,
				`--allow-fs-read=${LOADER_PATH}`,
			],
			stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
			// The loaded code must not read tokens or other secrets from the scanner's environment
			env: {},
			timeout: timeoutMs,
			// The loaded code can handle SIGTERM and keep the process running
			killSignal: 'SIGKILL',
		});
		child.once('message', (message) => {
			child.kill();
			const nodes = Array.isArray(message) ? message.map(toLoadedNode) : [];
			resolve(nodes.filter((node) => node !== null));
		});
		child.once('error', reject);
		child.once('exit', (code, signal) => {
			reject(new Error(`The node loader stopped before it sent the nodes (${signal ?? code})`));
		});
	});

const isMainConnection = (connection: unknown) =>
	(isRecord(connection) ? connection.type : connection) === 'main';

const isTriggerNode = (className: string, description: Record<string, unknown>) =>
	(Array.isArray(description.group) && description.group.includes('trigger')) ||
	className.endsWith('Trigger');

const isAiOnlyNode = ({ inputs, outputs }: Record<string, unknown>) =>
	Array.isArray(inputs) &&
	inputs.length === 0 &&
	Array.isArray(outputs) &&
	outputs.some((output) => !isMainConnection(output));

type UsableAsToolMessages = Record<
	'missingUsableAsTool' | 'triggerUsableAsTool' | 'aiOnlyUsableAsTool',
	string
>;

const findUsableAsToolMessage = (
	className: string,
	description: Record<string, unknown>,
	messages: UsableAsToolMessages,
): string | null => {
	const isSetToTrue = description.usableAsTool === true;
	if (isTriggerNode(className, description)) {
		return isSetToTrue ? messages.triggerUsableAsTool : null;
	}
	if (isAiOnlyNode(description)) {
		return isSetToTrue ? messages.aiOnlyUsableAsTool : null;
	}
	return description.usableAsTool === undefined ? messages.missingUsableAsTool : null;
};

/** The `node-usable-as-tool` rule, for descriptions that ESLint cannot read from the source */
export const checkUsableAsTool = async (node: LoadedNode): Promise<DescriptionProblem | null> => {
	if (!('description' in node) || !isRecord(node.description)) return null;
	const { rules } = await import('@n8n/eslint-plugin-community-nodes');
	const message = findUsableAsToolMessage(
		node.className,
		node.description,
		rules['node-usable-as-tool'].meta.messages,
	);
	return message ? { file: node.file, rule: USABLE_AS_TOOL_RULE, message } : null;
};
