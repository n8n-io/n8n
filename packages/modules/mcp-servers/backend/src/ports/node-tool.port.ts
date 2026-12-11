import type { McpServerNodeTool } from '@n8n/api-types';
import type { User } from '@n8n/db';

import type { WorkflowToolInputSchema } from '../utils/workflow-tool-input-schema';

export type NodeToolRefusal = 'node_unavailable' | 'credential_unavailable';

export type NodeToolCheck = { ok: true; description: string } | { ok: false; message: string };

export interface NodeToolRunOptions {
	waitMs: number;
}

type NodeToolStartedRun = { finished: Promise<void> } & (
	| { status: 'success'; output: unknown }
	| { status: 'error'; message: string }
	| { status: 'running' }
);

export type NodeToolRunResult =
	| { status: 'refused'; reason: NodeToolRefusal }
	| { status: 'invalid_input'; message: string }
	| NodeToolStartedRun;

export abstract class NodeToolPort {
	abstract check(user: User, projectId: string, node: McpServerNodeTool): Promise<NodeToolCheck>;

	abstract unavailableReason(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<NodeToolRefusal | null>;

	abstract inputSchema(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<WorkflowToolInputSchema>;

	abstract run(
		projectId: string,
		node: McpServerNodeTool,
		input: Record<string, unknown>,
		options: NodeToolRunOptions,
	): Promise<NodeToolRunResult>;
}
