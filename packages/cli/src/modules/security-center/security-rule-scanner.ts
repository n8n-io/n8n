import { Logger } from '@n8n/backend-common';
import { WorkflowHistoryRepository, WorkflowRepository, type WorkflowEntity } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { INode } from 'n8n-workflow';

import type { SecurityRuleDecision } from './database/entities/security-rule-state.entity';
import type { ISecurityStartupRule, SecurityRuleScan } from './security-rule.types';

const BATCH_SIZE = 100;

// Stored nodes can be malformed, so the scan skips an entry without a type.
function hasNodeType(node: unknown): node is INode {
	return isRecord(node) && typeof node.type === 'string';
}

function groupNodesByType(nodes: unknown): Map<string, INode[]> {
	const grouped = new Map<string, INode[]>();
	if (!Array.isArray(nodes)) return grouped;

	for (const node of nodes.filter(hasNodeType)) {
		const list = grouped.get(node.type);
		if (list) list.push(node);
		else grouped.set(node.type, [node]);
	}
	return grouped;
}

/**
 * Runs one scan pass over all workflows for several rules. Rules never read workflows
 * themselves, so a new rule adds work in memory, not another read of the workflow table.
 */
@Service()
export class SecurityRuleScanner {
	constructor(
		private readonly logger: Logger,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
	) {}

	/** One decision per rule. A rule that threw is absent, so it runs again on the next startup. */
	async scan(rules: ISecurityStartupRule[]): Promise<Map<string, SecurityRuleDecision>> {
		const startedAt = performance.now();
		const scans = new Map<string, SecurityRuleScan>();
		for (const rule of rules) scans.set(rule.getMetadata().id, rule.startScan());

		// One rule without a prefilter must see every workflow.
		const nodeTypes = rules.some((rule) => !rule.prefilterNodeTypes)
			? undefined
			: [...new Set(rules.flatMap((rule) => rule.prefilterNodeTypes ?? []))];

		let scannedCount = 0;
		let afterId: string | undefined;
		let pageIsFull = rules.length > 0;

		while (pageIsFull) {
			const page = await this.workflowRepository.findSecurityScanPage(
				afterId,
				BATCH_SIZE,
				nodeTypes,
			);
			pageIsFull = page.length === BATCH_SIZE;
			afterId = page.at(-1)?.id;
			scannedCount += page.length;

			const publishedNodes = await this.loadPublishedNodes(page);

			for (const workflow of page) {
				this.inspect(scans, workflow.id, workflow.nodes);
				const published = publishedNodes.get(workflow.id);
				if (published) this.inspect(scans, workflow.id, published);
			}
		}

		const decisions = new Map<string, SecurityRuleDecision>();
		// A rule that failed to inspect a workflow is no longer in `scans`.
		for (const [ruleId, scan] of scans) {
			try {
				decisions.set(ruleId, scan.produceResult());
			} catch (error) {
				this.logger.error('Security rule failed to produce a result', { ruleId, error });
			}
		}

		const seconds = ((performance.now() - startedAt) / 1000).toFixed(2);
		this.logger.info(`Security rules scanned ${scannedCount} workflows in ${seconds} seconds`, {
			ruleIds: rules.map((rule) => rule.getMetadata().id),
			// With a prefilter, only workflows that mention one of these node types are read.
			prefilterNodeTypes: nodeTypes ?? 'none',
		});

		return decisions;
	}

	private inspect(scans: Map<string, SecurityRuleScan>, workflowId: string, nodes: unknown) {
		const grouped = groupNodesByType(nodes);
		for (const [ruleId, scan] of scans) {
			try {
				scan.inspectWorkflow(workflowId, grouped);
			} catch (error) {
				// The rule gets no result, so it runs again on the next startup.
				this.logger.error('Security rule failed to inspect a workflow', {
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
