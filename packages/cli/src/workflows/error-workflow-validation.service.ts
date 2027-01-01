import { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { Workflow } from 'n8n-workflow';
import type { INode, IWorkflowSettings } from 'n8n-workflow';

import { WorkflowFinderService } from './workflow-finder.service';
import {
	WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';

import { SubworkflowPolicyDenialError } from '@/errors/subworkflow-policy-denial.error';
import { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks/subworkflow-policy-checker';
import { NodeTypes } from '@/node-types';

/**
 * Why a workflow cannot serve as another workflow's error handler. Callers turn
 * this into their own copy — the MCP tool teaches an agent how to self-correct,
 * the REST path states the problem — so the rules stay in one place while the
 * wording stays fit for each audience.
 */
export type ErrorWorkflowProblem =
	| { reason: 'not-found' }
	| { reason: 'not-published'; name: string }
	| { reason: 'no-error-trigger'; name: string; errorTriggerType: string }
	| { reason: 'caller-policy'; name: string }
	| { reason: 'engine-mismatch'; name: string };

/**
 * Validates a `settings.errorWorkflow` reference at write time.
 *
 * Runtime runs the named workflow with the failed run's context and checks only
 * the target's own caller policy, so nothing downstream establishes that the
 * person who wrote the setting may point at that workflow at all. Checking on
 * write also catches the four ways a link silently never fires: the target is
 * gone, unpublished, has no Error Trigger, or runs on engine v1 while the
 * workflow runs on engine v2.
 *
 * Callers must only run this when the reference actually changes, so a workflow
 * that already carries a stale link stays saveable.
 */
@Service()
export class ErrorWorkflowValidationService {
	constructor(
		private readonly globalConfig: GlobalConfig,
		private readonly nodeTypes: NodeTypes,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly workflowPublishedDataService: WorkflowPublishedDataService,
		private readonly subworkflowPolicyChecker: SubworkflowPolicyChecker,
		private readonly workflowVersionedSettings: WorkflowVersionedSettingsService,
	) {}

	/**
	 * The problem with the reference, or undefined when it is usable.
	 *
	 * @param parentEngineType The engine of the workflow that names the error workflow, after the write.
	 */
	async findProblem({
		errorWorkflowId,
		parentWorkflowId,
		parentEngineType,
		user,
	}: {
		errorWorkflowId: string;
		parentWorkflowId: string;
		parentEngineType?: IWorkflowSettings['engineType'];
		user: User;
	}): Promise<ErrorWorkflowProblem | undefined> {
		const loaded = await this.loadPublishedErrorWorkflow(errorWorkflowId, user);
		if ('problem' in loaded) return loaded.problem;

		// Engine v2 starts only an error workflow on engine v2. A v1 workflow may name either.
		const publishedSettings = this.workflowVersionedSettings.forPublishedRun(
			loaded.errorWorkflow.settings,
			loaded.publishedVersion,
		);
		if (parentEngineType === 'v2' && publishedSettings?.engineType !== 'v2') {
			return { reason: 'engine-mismatch', name: loaded.errorWorkflow.name };
		}

		// Runtime blocks the error workflow if this workflow may not call it as a
		// sub-workflow (see WorkflowExecutionService.executeErrorWorkflow). The
		// policy checker only reads the target's id + settings, so an empty-node
		// Workflow instance is sufficient.
		const errorWorkflowInstance = new Workflow({
			id: loaded.errorWorkflow.id,
			name: loaded.errorWorkflow.name,
			nodeTypes: this.nodeTypes,
			nodes: [],
			connections: {},
			active: false,
			settings: loaded.errorWorkflow.settings ?? {},
		});

		try {
			await this.subworkflowPolicyChecker.check(
				errorWorkflowInstance,
				parentWorkflowId,
				undefined,
				user.id,
			);
		} catch (error) {
			if (error instanceof SubworkflowPolicyDenialError) {
				return { reason: 'caller-policy', name: loaded.errorWorkflow.name };
			}
			throw error;
		}

		return undefined;
	}

	/**
	 * Same published Error Trigger checks as {@link findProblem}, for an agent
	 * caller. Agents are not workflows, so the caller-policy check uses the
	 * agent project and skips the engine-v2 mismatch rule.
	 */
	async findProblemForAgent({
		errorWorkflowId,
		parentProjectId,
		user,
	}: {
		errorWorkflowId: string;
		parentProjectId: string;
		user: User;
	}): Promise<ErrorWorkflowProblem | undefined> {
		const loaded = await this.loadPublishedErrorWorkflow(errorWorkflowId, user);
		if ('problem' in loaded) return loaded.problem;

		const errorWorkflowInstance = new Workflow({
			id: loaded.errorWorkflow.id,
			name: loaded.errorWorkflow.name,
			nodeTypes: this.nodeTypes,
			nodes: [],
			connections: {},
			active: false,
			settings: loaded.errorWorkflow.settings ?? {},
		});

		try {
			await this.subworkflowPolicyChecker.checkForProject(
				errorWorkflowInstance,
				parentProjectId,
				user.id,
			);
		} catch (error) {
			if (error instanceof SubworkflowPolicyDenialError) {
				return { reason: 'caller-policy', name: loaded.errorWorkflow.name };
			}
			throw error;
		}

		return undefined;
	}

	private async loadPublishedErrorWorkflow(
		errorWorkflowId: string,
		user: User,
	): Promise<
		| { problem: ErrorWorkflowProblem }
		| {
				errorWorkflow: NonNullable<
					Awaited<ReturnType<WorkflowFinderService['findWorkflowForUser']>>
				>;
				publishedVersion: { nodes?: INode[]; settings?: IWorkflowSettings };
		  }
	> {
		const { useWorkflowPublicationService } = this.globalConfig.workflows;
		const { errorTriggerType } = this.globalConfig.nodes;

		const errorWorkflow = await this.workflowFinderService.findWorkflowForUser(
			errorWorkflowId,
			user,
			['workflow:read'],
			{ includeActiveVersion: !useWorkflowPublicationService },
		);

		if (!errorWorkflow) return { problem: { reason: 'not-found' } };

		const publishedVersion = useWorkflowPublicationService
			? (await this.workflowPublishedDataService.getPublishedWorkflowData(errorWorkflowId))
					?.publishedVersion
			: errorWorkflow.activeVersionId
				? (errorWorkflow.activeVersion ?? undefined)
				: undefined;

		if (!publishedVersion) {
			return { problem: { reason: 'not-published', name: errorWorkflow.name } };
		}

		const hasErrorTrigger = (publishedVersion.nodes ?? []).some(
			(node) => node.type === errorTriggerType && node.disabled !== true,
		);

		if (!hasErrorTrigger) {
			return {
				problem: { reason: 'no-error-trigger', name: errorWorkflow.name, errorTriggerType },
			};
		}

		return { errorWorkflow, publishedVersion };
	}
}
