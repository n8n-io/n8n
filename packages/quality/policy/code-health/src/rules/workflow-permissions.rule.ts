import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import {
	findLineContaining,
	findWorkflowFiles,
	parseWorkflow,
	type WorkflowFile,
} from '../utils/workflow-scanner.js';

function toPosix(filePath: string): string {
	return filePath.split(path.sep).join('/');
}

function isDisallowedContinueOnError(value: boolean | string | undefined): boolean {
	if (value === true) return true;
	if (typeof value === 'string') {
		const trimmed = value.trim().toLowerCase();
		return trimmed !== '' && trimmed !== 'false';
	}
	return false;
}

function findJobHeaderLine(lines: string[], jobId: string): number {
	const escaped = jobId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(`^\\s+${escaped}:\\s*(?:#.*)?$`);
	for (let i = 0; i < lines.length; i++) {
		if (pattern.test(lines[i])) return i + 1;
	}
	return 1;
}

/**
 * Enforces GitHub Actions workflow safety invariants:
 * - Every newly added workflow file must declare a top-level `permissions:` block.
 * - Required checks gated by `ci-filter` in `mode: validate` must not set `continue-on-error`
 *   (true or expression-valued) on the gate job, the validate step, or any job in `needs:`.
 */
export class WorkflowPermissionsRule extends BaseRule<CodeHealthContext> {
	readonly id = 'workflow-permissions';
	readonly name = 'Workflow Permissions & Required Gate Safety';
	readonly description =
		'Added workflows must declare top-level permissions, and required ci-filter validate gates must not allow continue-on-error.';
	readonly severity = 'error' as const;

	async analyze(context: CodeHealthContext): Promise<Violation[]> {
		const { rootDir, addedFiles } = context;
		const addedSet =
			addedFiles && addedFiles.length > 0
				? new Set(addedFiles.map((p) => toPosix(path.normalize(p))))
				: undefined;

		const files = await findWorkflowFiles(rootDir);
		const violations: Violation[] = [];

		for (const filePath of files) {
			const workflow = parseWorkflow(filePath, rootDir);
			if (!workflow) continue;

			const relPosix = toPosix(workflow.relativePath);
			if (addedSet?.has(relPosix) && !workflow.hasTopLevelPermissions) {
				violations.push(
					this.createViolation(
						workflow.filePath,
						1,
						1,
						`${workflow.relativePath} does not declare a top-level \`permissions:\` block.`,
						'Add a minimal top-level `permissions:` block (for example `permissions: { contents: read }` or `permissions: {}`).',
					),
				);
			}

			violations.push(...this.checkRequiredGateSafety(workflow));
		}

		return violations;
	}

	private checkRequiredGateSafety(workflow: WorkflowFile): Violation[] {
		const violations: Violation[] = [];
		const jobById = new Map(workflow.jobs.map((job) => [job.id, job]));

		for (const job of workflow.jobs) {
			const validateStep = job.steps.find(
				(step) => step.uses?.includes('ci-filter') && step.with && step.with.mode === 'validate',
			);
			if (!validateStep) continue;

			const jobLine = findJobHeaderLine(workflow.lines, job.id);

			if (isDisallowedContinueOnError(job.continueOnError)) {
				violations.push(
					this.createViolation(
						workflow.filePath,
						findLineContaining(workflow.lines, 'continue-on-error', jobLine - 1),
						1,
						`${workflow.relativePath} required gate job "${job.id}" sets \`continue-on-error\`.`,
						'Remove `continue-on-error` from the required gate job so failed checks block merges.',
					),
				);
			}

			if (isDisallowedContinueOnError(validateStep.continueOnError)) {
				const stepStart = validateStep.uses
					? findLineContaining(workflow.lines, validateStep.uses, jobLine - 1) - 1
					: jobLine - 1;
				violations.push(
					this.createViolation(
						workflow.filePath,
						findLineContaining(workflow.lines, 'continue-on-error', stepStart),
						1,
						`${workflow.relativePath} job "${job.id}" sets \`continue-on-error\` on its \`ci-filter\` validate step.`,
						'Remove `continue-on-error` so failed required checks block merges.',
					),
				);
			}

			for (const neededId of job.needs) {
				const upstream = jobById.get(neededId);
				if (!upstream || !isDisallowedContinueOnError(upstream.continueOnError)) continue;

				const upstreamLine = findJobHeaderLine(workflow.lines, neededId);
				violations.push(
					this.createViolation(
						workflow.filePath,
						findLineContaining(workflow.lines, 'continue-on-error', upstreamLine - 1),
						1,
						`${workflow.relativePath} required job "${neededId}" (needed by "${job.id}") sets \`continue-on-error\`.`,
						'Remove `continue-on-error` from required jobs.',
					),
				);
			}
		}

		return violations;
	}
}
