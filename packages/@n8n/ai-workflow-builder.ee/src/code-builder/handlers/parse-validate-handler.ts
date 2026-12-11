/**
 * Parse and Validate Handler
 *
 * Handles parsing TypeScript workflow code to WorkflowJSON and validation.
 * Consolidates duplicate parse/validate logic that was previously in multiple
 * places in the code builder agent.
 */

import { getDefaultNodeVersion } from '@n8n/ai-utilities/node-catalog';
import type { Logger } from '@n8n/backend-common';
import {
	connectRequiredSubnodeInputs,
	describeAddedSubnodeConnection,
	parseWorkflowCodeToBuilder,
	registerNodeVersions,
	resolveNodePorts,
	validateWorkflow,
	workflow,
} from '@n8n/workflow-sdk';
import type { AddedSubnodeConnection, WorkflowBuilder, WorkflowJSON } from '@n8n/workflow-sdk';
import type { INodeTypes } from 'n8n-workflow';

import type { ParseAndValidateResult, ValidationWarning } from '../types';
import { stripImportStatements } from '../utils/extract-code';

/**
 * The SDK error for a node that has no version, when the SDK does not know the node type.
 * The SDK has no typed error for this case, so the node type is read from the message.
 * The message can say "latest version" or "default version".
 */
const UNKNOWN_NODE_VERSION_ERROR =
	/cannot find the (?:latest|default) version of node type '([^']+)'/;

/**
 * Error thrown when workflow code parsing fails.
 * Used by MCP tools to distinguish parse errors from other failures.
 */
export class WorkflowCodeParseError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'WorkflowCodeParseError';
	}
}

/**
 * Configuration for ParseValidateHandler
 */
export interface ParseValidateHandlerConfig {
	logger?: Logger;
	/** Whether to generate pin data for new nodes. Defaults to true. */
	generatePinData?: boolean;
	/**
	 * Optional node-type provider used to unlock the provider-gated validators
	 * in `validateWorkflow` (input-index checks, AI input-type support checks,
	 * main-output index checks, etc.). Without it those validators silently
	 * skip — agent-built workflows then pass validation despite real defects.
	 */
	nodeTypesProvider?: INodeTypes;
}

/**
 * Handles parsing and validation of workflow code.
 *
 * Consolidates the parse/validate logic that was duplicated in:
 * - Main loop (lines 784-846)
 * - Text editor auto-finalize (lines 695-765)
 * - Validate tool (lines 1428-1594)
 */
/** Validation issue from graph or JSON validation */
interface ValidationIssue {
	code: string;
	message: string;
	nodeName?: string;
}

export class ParseValidateHandler {
	private logger?: Logger;
	private generatePinData: boolean;
	private nodeTypesProvider?: INodeTypes;

	constructor(config: ParseValidateHandlerConfig = {}) {
		this.logger = config.logger;
		this.generatePinData = config.generatePinData ?? true;
		this.nodeTypesProvider = config.nodeTypesProvider;
	}

	/**
	 * Complete required AI subnode connections the generated code left unwired,
	 * e.g. an output parser with `autoFix: true` and no model. Needs node types,
	 * so a handler built without a provider leaves the workflow untouched.
	 */
	private connectRequiredInputs(json: WorkflowJSON): AddedSubnodeConnection[] {
		if (!this.nodeTypesProvider) return [];
		return connectRequiredSubnodeInputs(json, this.nodeTypesProvider);
	}

	/**
	 * Default version of a node type that the provider knows. This is the version that a
	 * new node gets. It is not always the latest version: a newer version can be opt-in.
	 */
	private defaultVersionFromProvider(nodeType: string): number | undefined {
		if (!this.nodeTypesProvider) return undefined;
		try {
			// Without a version, the provider returns the description that serves the default version.
			const { description } = this.nodeTypesProvider.getByNameAndVersion(nodeType);
			const version = getDefaultNodeVersion(description);
			return Number.isFinite(version) ? version : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * Parse workflow code to a builder.
	 *
	 * Code in the compact form can omit a node version. The SDK then needs the default
	 * version, which the host gives with a resolver or with node definition dirs. When
	 * the SDK does not know a node type, the handler takes the version from its provider,
	 * registers it, and parses the code again.
	 */
	private parseToBuilder(code: string): WorkflowBuilder {
		const registered = new Set<string>();
		for (;;) {
			try {
				return parseWorkflowCodeToBuilder(code);
			} catch (error) {
				const message = error instanceof Error ? error.message : '';
				const nodeType = UNKNOWN_NODE_VERSION_ERROR.exec(message)?.[1];
				// A node type that fails again after its registration would loop forever.
				if (nodeType === undefined || registered.has(nodeType)) throw error;
				const version = this.defaultVersionFromProvider(nodeType);
				if (version === undefined) throw error;
				registerNodeVersions({ [nodeType]: version });
				registered.add(nodeType);
			}
		}
	}

	/**
	 * Options for the graph validation pass.
	 *
	 * The provider unlocks the plugin validators that need node-type metadata, in
	 * the same way it does for `validateWorkflow`. One example is the expression
	 * prefix validator, which reads the parameter's editor type to leave
	 * SQL-editor fields alone. Passed to every graph pass, so the pre-update and
	 * post-update passes stay comparable for `[pre-existing]` annotation.
	 */
	private graphValidationOptions() {
		return this.nodeTypesProvider ? { nodeTypesProvider: this.nodeTypesProvider } : {};
	}

	/**
	 * Collect validation issues (errors or warnings) into the warnings array.
	 * Used to normalize all validation feedback for agent self-correction.
	 */
	private collectValidationIssues(
		issues: ValidationIssue[],
		allWarnings: ValidationWarning[],
		context: string,
		logLevel: 'warn' | 'info',
	): void {
		if (issues.length === 0) return;

		if (logLevel === 'warn') {
			this.logger?.warn(`Graph validation ${context.toLowerCase()}`, {
				[context.toLowerCase()]: issues.map((i) => i.message),
			});
		} else {
			this.logger?.info(`Graph validation ${context.toLowerCase()}`, {
				[context.toLowerCase()]: issues.map((i) => i.message),
			});
		}

		for (const issue of issues) {
			allWarnings.push({
				code: issue.code,
				message: issue.message,
				nodeName: issue.nodeName,
			});
		}
	}

	/**
	 * Validate an existing workflow (from JSON) using graph validation only.
	 *
	 * Used to discover pre-existing warnings before the agent starts editing,
	 * so those warnings can be annotated as [pre-existing] when shown to the agent.
	 *
	 * Skips JSON validation since we already have the JSON — graph validation
	 * alone is sufficient for discovering pre-existing warnings.
	 *
	 * @param json - The existing workflow JSON to validate
	 * @returns Array of validation warnings found in the existing workflow
	 */
	validateExistingWorkflow(json: WorkflowJSON): ValidationWarning[] {
		if (json.nodes.length === 0) {
			return [];
		}

		const builder = workflow.fromJSON(json);
		const allWarnings: ValidationWarning[] = [];
		const graphValidation = builder.validate(this.graphValidationOptions());
		this.collectValidationIssues(
			graphValidation.errors,
			allWarnings,
			'GRAPH VALIDATION ERRORS',
			'warn',
		);
		this.collectValidationIssues(
			graphValidation.warnings,
			allWarnings,
			'GRAPH VALIDATION WARNINGS',
			'info',
		);
		return allWarnings;
	}

	/**
	 * Run the same graph + JSON validation passes that `parseAndValidate` runs,
	 * but on a workflow that's already in JSON form (no parse step).
	 *
	 * Used by tools that mutate workflow JSON directly (e.g. partial update),
	 * so the resulting state is checked against the same rules a code-rewrite
	 * path would enforce. Does not throw — collects all issues into warnings.
	 */
	validateJSON(json: WorkflowJSON): ValidationWarning[] {
		if (json.nodes.length === 0) {
			return [];
		}

		const allWarnings: ValidationWarning[] = [];

		const builder = workflow.fromJSON(json);
		const graphValidation = builder.validate(this.graphValidationOptions());
		this.collectValidationIssues(
			graphValidation.errors,
			allWarnings,
			'GRAPH VALIDATION ERRORS',
			'warn',
		);
		this.collectValidationIssues(
			graphValidation.warnings,
			allWarnings,
			'GRAPH VALIDATION WARNINGS',
			'info',
		);

		const jsonValidation = validateWorkflow(json, {
			nodeTypesProvider: this.nodeTypesProvider,
			// The graph pass above already reports these via its default plugin
			// validators; re-checking them here duplicates the same warning with
			// different wording.
			allowDisconnectedNodes: true,
			allowNoTrigger: true,
		});
		this.collectValidationIssues(
			jsonValidation.errors,
			allWarnings,
			'JSON VALIDATION ERRORS',
			'warn',
		);
		this.collectValidationIssues(
			jsonValidation.warnings,
			allWarnings,
			'JSON VALIDATION WARNINGS',
			'info',
		);

		return allWarnings;
	}

	/**
	 * Parse TypeScript code to WorkflowJSON and validate.
	 *
	 * @param code - The TypeScript workflow code to parse
	 * @param currentWorkflow - Optional current workflow for context (used for pin data generation)
	 * @returns ParseAndValidateResult with workflow and any warnings
	 * @throws Error if parsing fails or there are validation errors
	 */
	async parseAndValidate(
		code: string,
		currentWorkflow?: WorkflowJSON,
	): Promise<ParseAndValidateResult> {
		// Strip import statements before parsing - SDK functions are available as globals
		const codeToParse = stripImportStatements(code);

		try {
			// Parse the TypeScript code to WorkflowBuilder
			this.logger?.debug('Parsing WorkflowCode', { codeLength: codeToParse.length });
			const builder = this.parseToBuilder(codeToParse);

			// Preserve IDs of nodes that already exist (by name) so editing a workflow doesn't skew the diff.
			const existingIdsByName = new Map(
				(currentWorkflow?.nodes ?? [])
					.filter((node): node is typeof node & { name: string } => Boolean(node.name))
					.map((node) => [node.name, node.id]),
			);
			builder.regenerateNodeIds(existingIdsByName);

			// Run graph + JSON validation
			const allWarnings: ValidationWarning[] = [];

			// Validate the graph structure BEFORE converting to JSON
			const graphValidation = builder.validate(this.graphValidationOptions());

			// Collect graph validation errors as warnings for agent self-correction
			this.collectValidationIssues(
				graphValidation.errors,
				allWarnings,
				'GRAPH VALIDATION ERRORS',
				'warn',
			);

			// Collect graph validation warnings
			this.collectValidationIssues(
				graphValidation.warnings,
				allWarnings,
				'GRAPH VALIDATION WARNINGS',
				'info',
			);

			// Convert to JSON for JSON-based validation
			const json = builder.toJSON();
			this.connectRequiredInputs(json);

			// Run JSON-based validation for additional checks
			const validationResult = validateWorkflow(json, {
				nodeTypesProvider: this.nodeTypesProvider,
				// The graph pass above already reports these via its default plugin
				// validators; re-checking them here duplicates the same warning with
				// different wording.
				allowDisconnectedNodes: true,
				allowNoTrigger: true,
			});

			// Collect JSON validation errors as warnings for agent self-correction
			this.collectValidationIssues(
				validationResult.errors,
				allWarnings,
				'JSON VALIDATION ERRORS',
				'warn',
			);

			// Collect JSON validation warnings
			this.collectValidationIssues(
				validationResult.warnings,
				allWarnings,
				'JSON VALIDATION WARNINGS',
				'info',
			);

			// Generate pin data for new nodes only (nodes not in currentWorkflow)
			if (this.generatePinData) {
				builder.generatePinData({ beforeWorkflow: currentWorkflow });
			}

			// Preserve IDs of groups that already exist (by name) so editing a workflow doesn't
			// skew the diff; new groups fall back to a deterministic ID.
			const existingGroupIdsByName = new Map(
				(currentWorkflow?.nodeGroups ?? []).map((group) => [group.name, group.id]),
			);

			// Convert to JSON with Dagre layout matching the FE's tidy-up
			const nodePorts = this.nodeTypesProvider
				? await resolveNodePorts(json, this.nodeTypesProvider)
				: undefined;
			const workflowJson: WorkflowJSON = builder.toJSON({
				tidyUp: true,
				existingGroupIdsByName,
				nodePorts,
			});
			// A fresh serialization, so the links added above have to be re-added.
			for (const link of this.connectRequiredInputs(workflowJson)) {
				allWarnings.push(describeAddedSubnodeConnection(link));
			}

			this.logger?.debug('Parsed workflow', {
				id: workflowJson.id,
				name: workflowJson.name,
				nodeCount: workflowJson.nodes.length,
			});

			// Return both workflow and warnings for agent self-correction
			return { workflow: workflowJson, warnings: allWarnings };
		} catch (error) {
			this.logger?.error('Failed to parse WorkflowCode', {
				error: error instanceof Error ? error.message : String(error),
				code: code.substring(0, 500),
			});

			throw new WorkflowCodeParseError(
				`Failed to parse generated workflow code: ${error instanceof Error ? error.message : 'Unknown error'}`,
			);
		}
	}

	/**
	 * Extract error context with line numbers for debugging.
	 *
	 * @param code - The code to extract context from
	 * @param errorMessage - The error message (may contain line number)
	 * @returns Formatted code context around the error
	 */
	getErrorContext(code: string, errorMessage: string): string {
		// Try to extract line number from error message (e.g., "at line 5" or "Line 5:")
		const lineMatch = errorMessage.match(/(?:line|Line)\s*(\d+)/i);
		if (!lineMatch) {
			// No line number - show first 10 lines as context
			const lines = code.split('\n').slice(0, 10);
			return `Code context:\n${lines.map((l, i) => `${i + 1}: ${l}`).join('\n')}`;
		}

		const errorLine = parseInt(lineMatch[1], 10);
		const lines = code.split('\n');

		// Show 3 lines before and after the error line
		const start = Math.max(0, errorLine - 4);
		const end = Math.min(lines.length, errorLine + 3);
		const context = lines
			.slice(start, end)
			.map((l, i) => {
				const lineNum = start + i + 1;
				const marker = lineNum === errorLine ? '> ' : '  ';
				return `${marker}${lineNum}: ${l}`;
			})
			.join('\n');

		const contextText = `Code around line ${errorLine}:\n${context}`;

		const hint = this.detectFixHint(lines, errorLine);
		if (hint) {
			return `${contextText}\n\n${hint}`;
		}

		return contextText;
	}

	/**
	 * Detect known error patterns near the error line and return a fix hint.
	 *
	 * Checks for `${{` inside backtick template literals — a common issue where
	 * JS interprets `${{` as template literal interpolation `${...}`.
	 */
	private detectFixHint(lines: string[], errorLine: number): string | null {
		const searchStart = Math.max(0, errorLine - 5);
		const searchEnd = Math.min(lines.length, errorLine + 5);
		const nearbyCode = lines.slice(searchStart, searchEnd).join('\n');

		// Detect ${{ inside backtick template literals (expr(`...${{...}}`))
		if (/expr\s*\(\s*`[^`]*\$\{\{/.test(nearbyCode)) {
			return (
				"HINT: The '$' before '{{' inside a backtick template literal is interpreted as JS template interpolation. " +
				// eslint-disable-next-line n8n-local-rules/no-interpolation-in-regular-string
				"Use single quotes instead of backticks for expr(), e.g. expr('Amount: ${{ $json.amount }}'). " +
				'Fix ALL occurrences in the file at once.'
			);
		}

		return null;
	}
}
