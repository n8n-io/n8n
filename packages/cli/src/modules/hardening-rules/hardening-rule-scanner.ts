import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { WorkflowHistoryRepository, WorkflowRepository, type WorkflowEntity } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { INode } from 'n8n-workflow';

import { withInlineAgentToolNodes } from '@/policy/policed-agent-nodes';

import type {
	IHardeningStartupRule,
	HardeningRuleScan,
	HardeningRuleScanResult,
} from './hardening-rule.types';

const BATCH_SIZE = 100;

// Stored nodes can be malformed, so the scan skips an entry without a type.
function hasNodeType(node: unknown): node is INode {
	return isRecord(node) && typeof node.type === 'string';
}

/** Groups by type, with the node tools of inline agents, which can run a node too. */
function groupNodesByType(nodes: unknown): Map<string, INode[]> {
	const grouped = new Map<string, INode[]>();
	if (!Array.isArray(nodes)) return grouped;

	for (const node of withInlineAgentToolNodes(nodes.filter(hasNodeType))) {
		const list = grouped.get(node.type);
		if (list) list.push(node);
		else grouped.set(node.type, [node]);
	}
	return grouped;
}

/**
 * Runs one scan pass over all workflows and agents for several rules. Rules never read workflows
 * themselves, so a new rule adds work in memory, not another read of the workflow table.
 */
@Service()
export class HardeningRuleScanner {
	constructor(
		private readonly logger: Logger,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	/** One result per rule. A rule that threw is absent, so it runs again on the next startup. */
	async scan(rules: IHardeningStartupRule[]): Promise<Map<string, HardeningRuleScanResult>> {
		const startedAt = performance.now();
		const scans = new Map<string, HardeningRuleScan>();
		for (const rule of rules) scans.set(rule.getMetadata().id, rule.startScan());

		// One rule without a prefilter must see every workflow.
		const nodeTypes = rules.some((rule) => !rule.prefilterNodeTypes)
			? undefined
			: [...new Set(rules.flatMap((rule) => rule.prefilterNodeTypes ?? []))];

		const workflowCount = scans.size > 0 ? await this.scanWorkflows(scans, nodeTypes) : 0;
		const agentCount = scans.size > 0 ? await this.scanAgents(scans) : 0;

		const results = new Map<string, HardeningRuleScanResult>();
		// A rule that failed to inspect a workflow is no longer in `scans`.
		for (const [ruleId, scan] of scans) {
			try {
				results.set(ruleId, scan.produceResult());
			} catch (error) {
				this.logger.error('Hardening rule failed to produce a result', { ruleId, error });
			}
		}

		const seconds = ((performance.now() - startedAt) / 1000).toFixed(2);
		this.logger.info(
			`Hardening rules scanned ${workflowCount} workflows and ${agentCount} agents in ${seconds} seconds`,
			{
				ruleIds: rules.map((rule) => rule.getMetadata().id),
				// With a prefilter, only workflows that mention one of these node types are read.
				prefilterNodeTypes: nodeTypes ?? 'none',
			},
		);

		return results;
	}

	/**
	 * Each workflow draft, and its published version when it differs. With `nodeTypes`, only the
	 * workflows that mention one of them are read.
	 */
	private async scanWorkflows(
		scans: Map<string, HardeningRuleScan>,
		nodeTypes: string[] | undefined,
	): Promise<number> {
		return await this.scanPages(
			async (afterId) =>
				await this.workflowRepository.findHardeningScanPage(afterId, BATCH_SIZE, nodeTypes),
			async (page) => {
				const publishedNodes = await this.loadPublishedNodes(page);
				for (const workflow of page) {
					this.inspect(scans, workflow.id, workflow.nodes);
					const published = publishedNodes.get(workflow.id);
					if (published) this.inspect(scans, workflow.id, published);
				}
			},
		);
	}

	/**
	 * Agents keep their node tools outside the workflow table, in the draft and the published
	 * version. Without the agents module, no agent runs a tool, and its entity is not loaded.
	 */
	private async scanAgents(scans: Map<string, HardeningRuleScan>): Promise<number> {
		if (!this.moduleRegistry.isActive('agents')) return 0;

		// Imported lazily: only an instance with the agents module reads agents.
		const { AgentPolicyService } = await import('@/modules/agents/agent-policy.service.js');
		const agentPolicy = Container.get(AgentPolicyService);

		return await this.scanPages(
			async (afterId) => await agentPolicy.findStoredNodesPage(afterId, BATCH_SIZE),
			(page) => {
				for (const { id, stored } of page) {
					for (const nodes of stored) this.inspect(scans, id, nodes);
				}
			},
		);
	}

	/**
	 * Reads pages keyset-paged by id until a page is not full, and gives each page to
	 * `inspectPage`. Returns how many rows it read.
	 */
	private async scanPages<Row extends { id: string }>(
		readPage: (afterId: string | undefined) => Promise<Row[]>,
		inspectPage: (page: Row[]) => Promise<void> | void,
	): Promise<number> {
		let count = 0;
		let afterId: string | undefined;
		let pageIsFull = true;
		while (pageIsFull) {
			const page = await readPage(afterId);
			pageIsFull = page.length === BATCH_SIZE;
			afterId = page.at(-1)?.id;
			count += page.length;
			await inspectPage(page);
		}
		return count;
	}

	private inspect(scans: Map<string, HardeningRuleScan>, workflowId: string, nodes: unknown) {
		const grouped = groupNodesByType(nodes);
		for (const [ruleId, scan] of scans) {
			try {
				scan.inspectWorkflow(workflowId, grouped);
			} catch (error) {
				// The rule gets no result, so it runs again on the next startup.
				this.logger.error('Hardening rule failed to inspect a workflow', {
					ruleId,
					workflowId,
					error,
				});
				scans.delete(ruleId);
			}
		}
	}

	/** The published nodes of the workflows whose published version differs from the draft. */
	private async loadPublishedNodes(workflows: WorkflowEntity[]): Promise<Map<string, INode[]>> {
		const workflowIdByVersionId = new Map<string, string>();
		for (const { id, activeVersionId, versionId } of workflows) {
			if (activeVersionId && activeVersionId !== versionId) {
				workflowIdByVersionId.set(activeVersionId, id);
			}
		}

		const nodesByWorkflowId = new Map<string, INode[]>();
		if (workflowIdByVersionId.size === 0) return nodesByWorkflowId;

		const versions = await this.workflowHistoryRepository.findNodesByVersionIds([
			...workflowIdByVersionId.keys(),
		]);
		for (const { versionId, nodes } of versions) {
			const workflowId = workflowIdByVersionId.get(versionId);
			if (workflowId) nodesByWorkflowId.set(workflowId, nodes);
		}
		return nodesByWorkflowId;
	}
}
