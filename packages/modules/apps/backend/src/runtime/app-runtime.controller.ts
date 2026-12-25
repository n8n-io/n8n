import {
	APP_RUNTIME_REQUEST_HEADER,
	appAgentChatRequestSchema,
	appAgentMessagesQuerySchema,
	appAgentResumeRequestSchema,
	appRuntimeDeleteRowsSchema,
	appRuntimeInsertRowsSchema,
	appRuntimeUpdateRowsSchema,
	ListDataTableContentQueryDto,
	type AgentSseEvent,
	type AppAgentPermission,
	type AppBinding,
	type AppBindingKind,
	type AppDataTableBinding,
	type AppDataTablePermission,
	type AppRuntimeMeResponse,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	createIpRateLimit,
	Get,
	Middleware,
	Patch,
	Post,
	RootLevelController,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { Principal } from '@n8n/permissions';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import cookieParser from 'cookie-parser';
import express, {
	type NextFunction,
	type Request,
	type RequestHandler,
	type Response,
} from 'express';
import type { z } from 'zod';

import type { AppInteractionType } from '../app-events';
import { AppsConfig } from '../apps.config';
import type { App } from '../app.entity';
import { AppAuthService } from '../auth/app-auth.service';
import {
	AppAgentPort,
	AppDataTablePort,
	AppWorkflowPort,
	type AppAgentTurn,
	type AppCallContext,
	type AppRow,
} from '../bindings/app-binding-ports';
import { toRuntimeBinding } from '../bindings/app-bindings.service';
import { AppRuntimeError } from '../bindings/app-runtime.error';
import { AppPreviewService } from '../preview/app-preview.service';
import { AppHostService, type AppHostKind } from '../serving/app-host.service';
import type { AppVersion } from '../versions/app-version.entity';
import { AppVersionRepository } from '../versions/app-version.repository';
import { AppAgentTurnLimiter, type AppAgentTurnSlot } from './app-agent-turn-limiter';

export const APP_RUNTIME_MAX_BODY_BYTES = 1024 * 1024;
const SSE_HEARTBEAT_INTERVAL_MS = 30_000;
const VISITOR_ERROR_MESSAGE = 'The agent could not answer.';

/** Without `read`, the response must not show which rows matched the filter. */
function readableRows(binding: AppDataTableBinding, rows: AppRow[]): AppRow[] {
	return binding.permissions.includes('read') ? rows : [];
}

const parseCookies = cookieParser();
const parseJson = express.json({ limit: APP_RUNTIME_MAX_BODY_BYTES });
const ipRateLimit = createIpRateLimit(Container.get(AppsConfig).rateLimitApi, 60_000);
const routeOptions = { skipAuth: true, ipRateLimit } as const;

type AppRuntimeUser = Pick<Principal, 'id' | 'email' | 'firstName' | 'lastName'>;

interface AppRuntimeContext {
	app: App;
	/** The bindings of the served version: the published one, or the one a preview session shows. */
	bindings: AppBinding[];
	user: AppRuntimeUser;
	versionId: string;
	isPreview: boolean;
	/** The n8n OAuth access token of the session. */
	sessionToken: string;
}

/** The app host of the request. A preview host serves a version that can be an unpublished draft. */
type AppRuntimeHost = { kind: AppHostKind; namespace: string };

interface AppRuntimeAdmission {
	app: App;
	versionId: string | null;
	user: AppRuntimeUser;
	sessionToken: string;
}

export interface AppRuntimeRequest<P = Record<string, string>> extends Request<P> {
	appRuntime?: AppRuntimeContext;
}

type KeyRequest = AppRuntimeRequest<{ key: string }>;
type RunRequest = AppRuntimeRequest<{ key: string; executionId: string }>;

/** A resolved agent request. `open` starts the turn after the turn limits admit it. */
interface AgentTurnRequest {
	ctx: AppCallContext;
	open: () => Promise<AppAgentTurn>;
}

async function run(handler: RequestHandler, req: Request, res: Response) {
	await new Promise<void>((resolve, reject) => {
		void handler(req, res, (error?: unknown) => (error ? reject(ensureError(error)) : resolve()));
	});
}

function parse<T>(
	schema: { safeParse(value: unknown): z.ZodSafeParseResult<T> },
	value: unknown,
	message: string,
): T {
	const parsed = schema.safeParse(value);
	if (!parsed.success) throw AppRuntimeError.invalidInput(message, parsed.error);
	return parsed.data;
}

function hasType(error: unknown, type: string) {
	return typeof error === 'object' && error !== null && 'type' in error && error.type === type;
}

/**
 * The API that app frontends call through `@n8n/app-sdk`. It is served only on
 * app hosts and preview hosts. The bindings of the served version are the only
 * source of authority: a request names a binding key, never a resource ID.
 */
@RootLevelController('/_n8n/api/v1', { surface: 'apps' })
export class AppRuntimeController {
	constructor(
		private readonly auth: AppAuthService,
		private readonly preview: AppPreviewService,
		private readonly versions: AppVersionRepository,
		private readonly hosts: AppHostService,
		private readonly dataTables: AppDataTablePort,
		private readonly workflows: AppWorkflowPort,
		private readonly agents: AppAgentPort,
		private readonly logger: Logger,
		private readonly events: EventService,
		private readonly agentTurns: AppAgentTurnLimiter,
	) {}

	/** App hosts bypass the main server middleware, so this parses cookies and bodies itself. */
	@Middleware()
	async prepare(req: AppRuntimeRequest, res: Response, next: NextFunction) {
		try {
			res.set('Cache-Control', 'no-store');
			const host = this.resolveHost(req);
			this.assertSameOriginRequest(req, host);
			await run(parseCookies, req, res);
			const isPreview = host?.kind === 'preview';
			const { app, versionId, user, sessionToken } = await this.admit(req, isPreview);
			const version = await this.servedVersion(app, versionId);
			await this.parseBody(req, res);
			req.appRuntime = {
				app,
				bindings: version.bindings,
				user,
				versionId: version.id,
				isPreview,
				sessionToken,
			};
			next();
		} catch (error) {
			this.sendError(res, error);
		}
	}

	@Get('/me', routeOptions)
	async me(req: AppRuntimeRequest, res: Response) {
		await this.answer(res, () => {
			const { user } = this.context(req);
			const body: AppRuntimeMeResponse = {
				user: {
					id: user.id,
					email: user.email ?? null,
					firstName: user.firstName ?? null,
					lastName: user.lastName ?? null,
				},
			};
			return body;
		});
	}

	@Get('/bindings', routeOptions)
	async bindings(req: AppRuntimeRequest, res: Response) {
		await this.answer(res, () => this.context(req).bindings.map(toRuntimeBinding));
	}

	@Get('/tables/:key/rows', routeOptions)
	async listRows(req: KeyRequest, res: Response) {
		await this.answer(res, async () => {
			const { ctx, binding } = this.resolve(req, 'dataTable', 'read');
			const query = parse(ListDataTableContentQueryDto, req.query, 'The query is invalid.');
			return await this.dataTables.listRows(ctx, binding.dataTableId, query);
		});
	}

	@Post('/tables/:key/rows', routeOptions)
	async insertRows(req: KeyRequest, res: Response) {
		await this.answer(
			res,
			async () => {
				const { ctx, binding } = this.resolve(req, 'dataTable', 'insert');
				const { data } = parse(appRuntimeInsertRowsSchema, req.body, 'The rows are invalid.');
				const rows = await this.dataTables.insertRows(ctx, binding.dataTableId, data);
				this.interacted(req, 'data_table_write');
				return { data: rows };
			},
			201,
		);
	}

	@Patch('/tables/:key/rows', routeOptions)
	async updateRows(req: KeyRequest, res: Response) {
		await this.answer(res, async () => {
			const { ctx, binding } = this.resolve(req, 'dataTable', 'update');
			const { filter, data } = parse(
				appRuntimeUpdateRowsSchema,
				req.body,
				'The update is invalid.',
			);
			const rows = await this.dataTables.updateRows(ctx, binding.dataTableId, filter, data);
			this.interacted(req, 'data_table_write');
			return { data: readableRows(binding, rows) };
		});
	}

	@Post('/tables/:key/rows/delete', routeOptions)
	async deleteRows(req: KeyRequest, res: Response) {
		await this.answer(res, async () => {
			const { ctx, binding } = this.resolve(req, 'dataTable', 'delete');
			const { filter } = parse(appRuntimeDeleteRowsSchema, req.body, 'The filter is invalid.');
			const rows = await this.dataTables.deleteRows(ctx, binding.dataTableId, filter);
			this.interacted(req, 'data_table_write');
			return { data: readableRows(binding, rows) };
		});
	}

	@Post('/workflows/:key/run', routeOptions)
	async runWorkflow(req: KeyRequest, res: Response) {
		await this.answer(res, async () => {
			const { ctx, binding } = this.resolve(req, 'workflow');
			const { app, user, sessionToken, isPreview } = this.context(req);
			ctx.runnerIdentity = await this.auth.sealVisitor(
				app,
				sessionToken,
				user.id,
				isPreview ? 'preview' : 'published',
			);
			const result = await this.workflows.run(ctx, binding.workflowId, req.body ?? {});
			this.interacted(req, 'workflow_run');
			if (result.status === 'running') res.status(202);
			return result;
		});
	}

	@Get('/workflows/:key/runs/:executionId', routeOptions)
	async getRun(req: RunRequest, res: Response) {
		await this.answer(res, async () => {
			const { ctx, binding } = this.resolve(req, 'workflow');
			const result = await this.workflows.getRun(ctx, binding.workflowId, req.params.executionId);
			if (result.status === 'running') res.status(202);
			return result;
		});
	}

	@Post('/agents/:key/chat', routeOptions)
	async chat(req: KeyRequest, res: Response) {
		await this.stream(res, (signal) => {
			const { ctx, binding } = this.resolve(req, 'agent', 'chat');
			const body = parse(appAgentChatRequestSchema, req.body, 'The message is invalid.');
			return {
				ctx,
				open: async () => {
					const turn = await this.agents.chat(ctx, binding.agentId, body, signal);
					this.interacted(req, 'agent_message');
					return turn;
				},
			};
		});
	}

	@Post('/agents/:key/chat/resume', routeOptions)
	async resume(req: KeyRequest, res: Response) {
		await this.stream(res, (signal) => {
			const { ctx, binding } = this.resolve(req, 'agent', 'chat');
			const body = parse(appAgentResumeRequestSchema, req.body, 'The resume request is invalid.');
			return {
				ctx,
				open: async () => await this.agents.resume(ctx, binding.agentId, body, signal),
			};
		});
	}

	@Get('/agents/:key/messages', routeOptions)
	async messages(req: KeyRequest, res: Response) {
		await this.answer(res, async () => {
			const { ctx, binding } = this.resolve(req, 'agent', 'history');
			const { sessionId } = parse(appAgentMessagesQuerySchema, req.query, 'The query is invalid.');
			return await this.agents.messages(ctx, binding.agentId, sessionId);
		});
	}

	/**
	 * Other apps share the parent domain, so the browser sends this app's cookies
	 * with their cross-origin requests. The custom header forces a CORS preflight,
	 * which this API never approves.
	 */
	private assertSameOriginRequest(req: Request, host: AppRuntimeHost | undefined) {
		if (req.get(APP_RUNTIME_REQUEST_HEADER) !== '1') {
			throw new AppRuntimeError(
				403,
				'forbidden_origin',
				`Send the ${APP_RUNTIME_REQUEST_HEADER} header with every app API request.`,
			);
		}
		const fetchSite = req.get('sec-fetch-site');
		const origin = req.get('origin');
		const expectedOrigin = !host
			? null
			: host.kind === 'preview'
				? this.hosts.previewOrigin(host.namespace)
				: this.hosts.origin(host.namespace);
		if (
			(fetchSite !== undefined && fetchSite !== 'same-origin') ||
			(origin !== undefined && origin !== expectedOrigin)
		) {
			throw new AppRuntimeError(403, 'forbidden_origin', 'Call the app API from the app itself.');
		}
		// `req.is` returns null for a request without a body, which needs no content type.
		if (
			['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) &&
			req.is('application/json') === false
		) {
			throw new AppRuntimeError(
				415,
				'unsupported_media_type',
				'Send the request body as application/json.',
			);
		}
	}

	private resolveHost(req: Request): AppRuntimeHost | undefined {
		const preview = this.hosts.previewNamespace(req);
		if (preview) return { kind: 'preview', namespace: preview };
		const published = this.hosts.namespace(req);
		return published ? { kind: 'published', namespace: published } : undefined;
	}

	/** Only here does a `NotFoundError` mean that the host has no app to serve. */
	private async admit(req: Request, isPreview: boolean): Promise<AppRuntimeAdmission> {
		try {
			return isPreview ? await this.admitPreview(req) : await this.admitPublished(req);
		} catch (error) {
			if (error instanceof NotFoundError) {
				throw new AppRuntimeError(404, 'app_not_found', 'App not found.');
			}
			throw error;
		}
	}

	private async admitPublished(req: Request): Promise<AppRuntimeAdmission> {
		const admission = await this.auth.admit(req);
		if (!admission.ok) {
			throw admission.reason === 'insufficient_scope'
				? new AppRuntimeError(403, 'forbidden', "You don't have access to this app.")
				: new AppRuntimeError(401, 'unauthenticated', 'Sign in to access this app.');
		}
		return {
			app: admission.app,
			versionId: admission.app.publishedVersionId,
			user: admission.security.subject,
			sessionToken: admission.token,
		};
	}

	/** A preview session belongs to an editor who can read the app, so the visitor is that user. */
	private async admitPreview(req: Request): Promise<AppRuntimeAdmission> {
		const admitted = await this.preview.admit(req);
		if (!admitted) {
			throw new AppRuntimeError(
				401,
				'unauthenticated',
				'This preview session ended. Open the preview again.',
			);
		}
		const { app, versionId, security, token } = admitted;
		return { app, versionId, user: security.subject, sessionToken: token };
	}

	private interacted(req: AppRuntimeRequest, interactionType: AppInteractionType) {
		const { app, user, versionId, isPreview } = this.context(req);
		this.events.emit('app-interacted', {
			appId: app.id,
			versionId,
			userId: user.id,
			interactionType,
			isPreview,
		});
	}

	private async servedVersion(app: App, versionId: string | null): Promise<AppVersion> {
		const version = versionId ? await this.versions.findVersionById(versionId, {}) : null;
		if (!version || version.appId !== app.id) {
			throw new AppRuntimeError(404, 'app_not_found', 'App not found.');
		}
		return version;
	}

	private async parseBody(req: Request, res: Response) {
		try {
			await run(parseJson, req, res);
		} catch (error) {
			if (hasType(error, 'entity.too.large')) {
				throw new AppRuntimeError(
					413,
					'payload_too_large',
					`The request body must be at most ${APP_RUNTIME_MAX_BODY_BYTES} bytes.`,
				);
			}
			throw AppRuntimeError.invalidInput('The request body is not valid JSON.');
		}
	}

	private context(req: AppRuntimeRequest): AppRuntimeContext {
		if (!req.appRuntime)
			throw new AppRuntimeError(401, 'unauthenticated', 'Sign in to access this app.');
		return req.appRuntime;
	}

	private resolve<K extends AppBindingKind>(
		req: KeyRequest,
		kind: K,
		permission?: K extends 'dataTable'
			? AppDataTablePermission
			: K extends 'agent'
				? AppAgentPermission
				: never,
	): { ctx: AppCallContext; binding: Extract<AppBinding, { kind: K }> } {
		const { app, bindings, user } = this.context(req);
		const { key } = req.params;
		const binding = bindings.find(
			(candidate): candidate is Extract<AppBinding, { kind: K }> =>
				candidate.key === key && candidate.kind === kind,
		);
		if (!binding) {
			throw new AppRuntimeError(
				404,
				'binding_not_found',
				`The app has no ${kind} bound as "${key}".`,
			);
		}
		if (
			permission !== undefined &&
			'permissions' in binding &&
			!(binding.permissions as string[]).includes(permission)
		) {
			throw new AppRuntimeError(
				403,
				'permission_denied',
				`The binding "${key}" does not allow ${permission} access.`,
			);
		}
		return {
			binding,
			ctx: {
				appId: app.id,
				namespace: app.namespace,
				projectId: app.projectId,
				bindingKey: key,
				userId: user.id,
			},
		};
	}

	private async answer(res: Response, call: () => unknown, status = 200) {
		try {
			const body = await call();
			if (res.statusCode === 200) res.status(status);
			res.json(body);
		} catch (error) {
			this.sendError(res, error);
		}
	}

	/**
	 * Refusals answer as JSON before the stream opens. Failures inside the run become SSE `error` events.
	 * A turn that n8n refuses for lack of room after the stream opened ends with a busy `error` event.
	 * The turn slot is held until the run stops, including after the visitor disconnects.
	 */
	private async stream(res: Response, prepare: (signal: AbortSignal) => AgentTurnRequest) {
		const abortController = new AbortController();
		res.once('close', () => abortController.abort());

		let slot: AppAgentTurnSlot | undefined;
		try {
			let turn: AppAgentTurn;
			try {
				const { ctx, open } = prepare(abortController.signal);
				slot = this.agentTurns.claim(ctx);
				turn = await open();
			} catch (error) {
				// The turn did not start, so it does not count toward the hourly limit.
				slot?.refund();
				this.sendError(res, error);
				return;
			}
			await this.sendEvents(res, turn);
			// n8n had no room for the turn, so it did not run either.
			if (turn.refused?.()) slot?.refund();
		} finally {
			slot?.release();
		}
	}

	private async sendEvents(res: Response, turn: AppAgentTurn) {
		res.status(200).set({
			'Content-Type': 'text/event-stream; charset=UTF-8',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
		});
		res.flushHeaders();
		const write = (chunk: string) => {
			if (!res.writableEnded && !res.destroyed) res.write(chunk);
		};
		const send = (event: AgentSseEvent) => write(`data: ${JSON.stringify(event)}\n\n`);
		write(':ok\n\n');
		const heartbeat = setInterval(() => write(':ping\n\n'), SSE_HEARTBEAT_INTERVAL_MS);
		try {
			for await (const event of turn.events) send(event);
		} catch (error) {
			this.logger.error('App agent stream failed.', { error });
			send({ type: 'error', message: VISITOR_ERROR_MESSAGE });
		} finally {
			clearInterval(heartbeat);
			res.end();
		}
	}

	private sendError(res: Response, error: unknown) {
		if (res.headersSent) {
			res.destroy();
			return;
		}
		res.set('Cache-Control', 'no-store');
		if (error instanceof AppRuntimeError) {
			res.status(error.status).json(error.toBody());
			return;
		}
		if (error instanceof NotFoundError) {
			res
				.status(404)
				.json({ code: 'resource_missing', message: 'A resource that the app uses is missing.' });
			return;
		}
		this.logger.error('App API request failed.', { error });
		res.status(500).json({ code: 'execution_failed', message: 'The request failed.' });
	}
}
