import { Logger } from '@n8n/backend-common';
import { WorkflowHistoryRepository, WorkflowRepository, type WorkflowEntity } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { INode } from 'n8n-workflow';

import { groupNodesByType } from '@/workflows/group-nodes-by-type';

import {
	isInstanceRule,
	type ISecurityStartupRule,
	type SecurityRuleResult,
	type SecurityRuleScan,
} from './security-rule.types';

const BATCH_SIZE = 100;

export type ScannedWorkflowInfo = Pick<
	WorkflowEntity,
	'id' | 'name' | 'activeVersionId' | 'updatedAt' | 'isArchived'
>;

export interface SecurityScanOutput {
	/** One result per rule. A rule that threw is absent. */
	results: Map<string, SecurityRuleResult>;
	/** The scanned workflows that some rule reported, by id. */
	affectedWorkflows: Map<string, ScannedWorkflowInfo>;
}

// Stored nodes can be malformed, so the scan skips an entry without a type.
function hasNodeType(node: unknown): node is INode {
	return isRecord(node) && typeof node.type === 'string';
}

function groupValidNodesByType(nodes: unknown): Map<string, INode[]> {
	return groupNodesByType(Array.isArray(nodes) ? nodes.filter(hasNodeType) : []);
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

	async scan(rules: ISecurityStartupRule[]): Promise<SecurityScanOutput> {
		const startedAt = performance.now();
		// Instance rules see no workflow. Without a workflow rule, the scan reads no workflow.
		const workflowRules = rules.filter((rule) => !isInstanceRule(rule));
		const workflowScans = new Map<string, SecurityRuleScan>();
		const instanceScans = new Map<string, SecurityRuleScan>();
		for (const rule of rules) {
			const target = isInstanceRule(rule) ? instanceScans : workflowScans;
			target.set(rule.getMetadata().id, rule.startScan());
		}

		// One rule without a prefilter must see every workflow.
		const nodeTypes = workflowRules.some((rule) => !rule.prefilterNodeTypes)
			? undefined
			: [...new Set(workflowRules.flatMap((rule) => rule.prefilterNodeTypes ?? []))];

		const scanned = new Map<string, ScannedWorkflowInfo>();
		let afterId: string | undefined;
		let pageIsFull = workflowRules.length > 0;

		while (pageIsFull) {
			const page = await this.workflowRepository.findSecurityScanPage(
				afterId,
				BATCH_SIZE,
				nodeTypes,
			);
			pageIsFull = page.length === BATCH_SIZE;
			afterId = page.at(-1)?.id;

			const publishedNodes = await this.loadPublishedNodes(page);

			for (const workflow of page) {
				scanned.set(workflow.id, workflow);
				this.inspect(workflowScans, workflow.id, workflow.nodes);
				const published = publishedNodes.get(workflow.id);
				if (published) this.inspect(workflowScans, workflow.id, published);
			}
		}

		const results = new Map<string, SecurityRuleResult>();
		const affectedWorkflows = new Map<string, ScannedWorkflowInfo>();
		// A workflow rule that failed to inspect a workflow is no longer in `workflowScans`.
		for (const [ruleId, scan] of [...workflowScans, ...instanceScans]) {
			try {
				const result = scan.produceResult();
				results.set(ruleId, result);
				for (const id of result.affectedWorkflowIds) {
					const workflow = scanned.get(id);
					if (workflow) affectedWorkflows.set(id, workflow);
				}
			} catch (error) {
				this.logger.error('Security rule failed to produce a result', { ruleId, error });
			}
		}

		const seconds = ((performance.now() - startedAt) / 1000).toFixed(2);
		this.logger.info(`Security rules scanned ${scanned.size} workflows in ${seconds} seconds`, {
			ruleIds: rules.map((rule) => rule.getMetadata().id),
			// With a prefilter, only workflows that mention one of these node types are read.
			prefilterNodeTypes: nodeTypes ?? 'none',
			affectedWorkflows: affectedWorkflows.size,
		});

		return { results, affectedWorkflows };
	}

	/**
	 * Checks one workflow, its draft and its published version, against several rules. Returns
	 * whether each rule finds its node there, or `undefined` when the workflow does not exist.
	 */
	async scanWorkflow(
		rules: ISecurityStartupRule[],
		workflowId: string,
	): Promise<Map<string, boolean> | undefined> {
		const workflow = await this.workflowRepository.findMigrationScanWorkflow(workflowId);
		if (!workflow) return undefined;

		const scans = new Map<string, SecurityRuleScan>();
		for (const rule of rules) {
			if (!isInstanceRule(rule)) scans.set(rule.getMetadata().id, rule.startScan());
		}

		this.inspect(scans, workflow.id, workflow.nodes);
		const published = (await this.loadPublishedNodes([workflow])).get(workflow.id);
		if (published) this.inspect(scans, workflow.id, published);

		const affected = new Map<string, boolean>();
		for (const [ruleId, scan] of scans) {
			try {
				affected.set(ruleId, scan.produceResult().affectedWorkflowIds.includes(workflow.id));
			} catch (error) {
				this.logger.error('Security rule failed to produce a result', { ruleId, error });
			}
		}
		return affected;
	}

	private inspect(scans: Map<string, SecurityRuleScan>, workflowId: string, nodes: unknown) {
		const grouped = groupValidNodesByType(nodes);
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
