import type { IExecutionResponse } from '@n8n/db';
import type express from 'express';
import type { ExecutionBoundHitlCallbackReference } from 'n8n-core';
import { parseHitlCallbackReference, verifyHitlCallbackReference } from 'n8n-core';
import type { IHttpRequestMethods, INode } from 'n8n-workflow';

import { WaitingWebhooks } from './waiting-webhooks';
import { sanitizeWebhookRequest } from './webhook-request-sanitizer';
import type { IWebhookResponseCallbackData, WaitingWebhookRequest } from './webhook.types';

import type { EngineV2ResumeRequest } from '@/interfaces';

interface ValidatedCallback {
	execution: IExecutionResponse;
	executionId: string;
	node: INode;
}

type ValidationResult = { ok: true; value: ValidatedCallback } | { ok: false; status: number };

/**
 * Shared base for the fixed-URL HITL interaction webhook handlers (Slack, Telegram).
 * The Send and Wait reference travels in the request body (not the URL); the platform's own
 * request-authenticity check happens downstream in that node's webhook handler. Subclasses
 * supply how to read the reference (`readReference`) and may mark the request before it
 * resumes (`beforeResume`).
 */
export abstract class HitlInteractionWebhooks extends WaitingWebhooks {
	protected reject(res: express.Response, status: number): IWebhookResponseCallbackData {
		res.status(status).send('');
		return { noWebhookResponse: true };
	}

	/** The platform posts to one fixed URL, so the route has no execution to read the method from. */
	async getWebhookMethods(): Promise<IHttpRequestMethods[]> {
		return ['POST'];
	}

	/** Reads the callback reference from the raw HTTP body, or an empty string if it has none. */
	protected abstract readReference(req: WaitingWebhookRequest): Promise<string>;

	/**
	 * The platform node this route may resume, for example `n8n-nodes-base.slack`.
	 * The route also resumes `${platformNodeType}Tool` and `${platformNodeType}HitlTool`.
	 * An AI Agent calls the tool node. The HITL tool node adds a Send and Wait gate.
	 * Both variants share this interaction webhook with the platform node.
	 */
	protected abstract readonly platformNodeType: string;

	/**
	 * Response when the request carries no resumable reference. Defaults to 400; platforms
	 * that also deliver fire-and-forget interactions here (Slack URL buttons) override to 200.
	 */
	protected handleUnrecognizedCallback(res: express.Response): IWebhookResponseCallbackData {
		return this.reject(res, 400);
	}

	/** Runs after the callback is verified and confirmed resumable, before the shared resume. */
	protected beforeResume(_req: WaitingWebhookRequest): void {}

	/**
	 * Checks that the reference was minted by the wait the execution is in, and that the
	 * execution is still resumable.
	 */
	private async validate(parsed: ExecutionBoundHitlCallbackReference): Promise<ValidationResult> {
		const execution = await this.getExecution(parsed.executionId);
		if (!execution) return { ok: false, status: 404 };

		const waiting = execution.data.executionData?.nodeExecutionStack[0];
		const waitId = waiting?.metadata?.approvalWaitId;
		// Answer like a missing execution, so a bad reference learns nothing about the run.
		if (
			!waiting ||
			!waitId ||
			waiting.node.name !== execution.data.resultData.lastNodeExecuted ||
			!verifyHitlCallbackReference(parsed, waitId, this.instanceSettings.hmacSignatureSecret)
		) {
			return { ok: false, status: 404 };
		}

		if (
			execution.status === 'running' ||
			// oxlint-disable-next-line typescript/no-deprecated
			execution.finished ||
			execution.data?.resultData?.error ||
			// A run parked at a node boundary is not waiting for this interaction.
			execution.data?.waitReason === 'suspended'
		) {
			// Replayed or late interaction: nothing left to resume.
			return { ok: false, status: 409 };
		}

		const workflow = this.createWorkflow(execution.workflowData);
		const node = workflow.getNode(waiting.node.name);
		if (!node) return { ok: false, status: 404 };

		return { ok: true, value: { execution, executionId: parsed.executionId, node } };
	}

	async executeWebhook(
		req: WaitingWebhookRequest,
		res: express.Response,
	): Promise<IWebhookResponseCallbackData> {
		// Strip n8n auth/browserId cookies before node code sees the request.
		sanitizeWebhookRequest(req);

		if (req.method !== 'POST') return this.reject(res, 404);

		const reference = await this.readReference(req);
		const stepId = this.dataPlane.readApprovalCallback(reference);
		if (stepId) return await this.resumeEngineV2Callback(req, res, stepId, reference);

		// The instance secret cannot verify a step-bound reference.
		const parsed = parseHitlCallbackReference(reference);
		if (parsed?.kind !== 'execution') return this.handleUnrecognizedCallback(res);

		const validated: ValidationResult = await this.validate(parsed);
		if (!validated.ok) return this.reject(res, validated.status);

		return await this.resumeAtNode(req, res, validated.value);
	}

	/** Resumes a wait on the engine v2 data plane, which verifies the callback. */
	private async resumeEngineV2Callback(
		req: WaitingWebhookRequest,
		res: express.Response,
		stepId: string,
		reference: string,
	): Promise<IWebhookResponseCallbackData> {
		const located = await this.dataPlane.locateResume({ id: stepId, token: reference });
		// Like a v1 callback that fails its HMAC check, a bad callback answers 404.
		if (!located.ok) return this.reject(res, located.status === 401 ? 404 : located.status);

		const { execution: snapshot, target } = located.value;
		if (target === null) return this.reject(res, 409);

		const resume = await this.buildV1ResumeExecution(snapshot, target.nodeId);
		if (!resume) return this.reject(res, 404);

		return await this.resumeAtNode(req, res, {
			execution: resume.execution,
			executionId: snapshot.id,
			node: resume.node,
			engineResume: { stepId: target.stepId, token: reference },
		});
	}

	/**
	 * The end of both resume paths. It resumes only a node of this platform, and
	 * it marks the request only after the wait is confirmed resumable.
	 */
	private async resumeAtNode(
		req: WaitingWebhookRequest,
		res: express.Response,
		{
			execution,
			executionId,
			node,
			engineResume,
		}: ValidatedCallback & { engineResume?: EngineV2ResumeRequest },
	): Promise<IWebhookResponseCallbackData> {
		// Accept the platform node, its tool variant, and its HITL tool variant.
		// Reject every other node type, including another platform's tool.
		if (
			node.type !== this.platformNodeType &&
			node.type !== `${this.platformNodeType}Tool` &&
			node.type !== `${this.platformNodeType}HitlTool`
		) {
			return this.reject(res, 404);
		}

		// The resume routes on the node id as the webhook suffix. Execution snapshots are frozen
		// copies that can predate id enforcement, and an id-less node resolves to an empty suffix.
		if (!node.id) return this.reject(res, 404);

		this.beforeResume(req);

		return await this.getWebhookExecutionData({
			execution,
			req,
			res,
			lastNodeExecuted: node.name,
			executionId,
			suffix: node.id,
			engineResume,
		});
	}
}
