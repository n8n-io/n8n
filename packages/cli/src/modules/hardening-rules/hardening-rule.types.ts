import type { INode, JsonObject } from 'n8n-workflow';
import type { z } from 'zod';

/** What a rule stores after its scan. Each rule defines its own shape with `scanResultSchema`. */
export type HardeningRuleScanResult = JsonObject;

export interface HardeningRuleInfo {
	/** Stable. A rule whose logic changes gets a new id, so it runs once more. */
	id: string;
	/** Why n8n disables or blocks the node. Users see it when they try to add or change it. */
	description: string;
}

/** The state of one rule during one scan. A new scan gets a new one, so scans cannot mix. */
export interface HardeningRuleScan<
	TResult extends HardeningRuleScanResult = HardeningRuleScanResult,
> {
	/** Called for each scanned workflow version: the draft, and the published version if it differs. */
	inspectWorkflow(workflowId: string, nodesGroupedByType: Map<string, INode[]>): void;
	produceResult(): TResult;
}

/** A rule that runs once, at the first startup of a main. It never reads workflows itself. */
export interface IHardeningStartupRule<
	TResult extends HardeningRuleScanResult = HardeningRuleScanResult,
> {
	getMetadata(): HardeningRuleInfo;
	/**
	 * Node types this rule looks for. The scan uses them for the SQL prefilter.
	 * `undefined` means that the rule must see every workflow.
	 */
	readonly prefilterNodeTypes?: string[];
	/** Validates a stored result before use, because the database holds plain JSON. */
	readonly scanResultSchema: z.ZodType<TResult>;
	startScan(): HardeningRuleScan<TResult>;
}
