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

/**
 * Enforces GitHub Actions workflow safety invariants:
 * - Every newly added workflow file must declare a top-level `permissions:` block.
 * - Required checks gated by `ci-filter` in `mode: validate` must not set `continue-on-error: true`
 *   on the validate step or on any job in their `needs:` list.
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

			if (validateStep.continueOnError) {
				violations.push(
					this.createViolation(
						workflow.filePath,
						findLineContaining(workflow.lines, 'continue-on-error'),
						1,
						`${workflow.relativePath} job "${job.id}" sets \`continue-on-error: true\` on its \`ci-filter\` validate step.`,
						'Remove `continue-on-error: true` so failed required checks block merges.',
					),
				);
			}

			for (const neededId of job.needs) {
				const upstream = jobById.get(neededId);
				if (!upstream?.continueOnError) continue;

				violations.push(
					this.createViolation(
						workflow.filePath,
						findLineContaining(workflow.lines, `${neededId}:`),
						1,
						`${workflow.relativePath} required job "${neededId}" (needed by "${job.id}") sets \`continue-on-error: true\`.`,
						'Remove `continue-on-error: true` from required jobs.',
					),
				);
			}
		}

		return violations;
	}
}
