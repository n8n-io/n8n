import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
	type CatalogDto,
	getActionToolName,
	getN8nCredentialTypeName,
	getProxyToolName,
	type IntegrationDetailDto,
	type IntegrationSummaryDto,
	isApiKeyAuthMethod,
	type RegistryEndpointDto,
	type ResolvedIntegration,
	type ToolCallDto,
} from '@n8n/connectors-manifest';
import { n8nRegistryDir } from '@n8n/connectors-registry';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import {
	getOAuthProtectedResourceMetadataUrl,
	mcpAuthRouter,
} from '@modelcontextprotocol/sdk/server/auth/router.js';
import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';

import type { Config } from '../config';
import type { RegistryEndpoint, Store, User } from '../db/store';
import { badRequest, forbidden, HttpError, notFound, unauthorized } from '../errors';
import { createMcpHandler } from '../mcp/mcp-handler';
import type { OAuthProvider } from '../auth/oauth-provider';
import { BUILT_IN_REGISTRY_PATH, type RegistryService } from '../registry/registry.service';
import { type AuthService, toUserDto } from '../services/auth.service';
import type { ConnectionService } from '../services/connection.service';
import type { N8nService } from '../services/n8n.service';
import type { ConnectLinkService } from '../services/connect-link.service';
import type { ToolService } from '../services/tool.service';
import type { UpstreamOAuthService } from '../services/upstream-oauth.service';

export interface AppServices {
	config: Config;
	store: Store;
	auth: AuthService;
	registry: RegistryService;
	connections: ConnectionService;
	n8n: N8nService;
	tools: ToolService;
	connectLinks: ConnectLinkService;
	oauth: OAuthProvider;
	upstreamOAuth: UpstreamOAuthService;
}

const SESSION_COOKIE = 'n8n-connectors-session';

const credentialsBody = z.object({ email: z.string(), password: z.string() });
const createRegistryBody = z.object({
	name: z.string().trim().min(1),
	url: z.string().url(),
	priority: z.number().int(),
});
const updateRegistryBody = createRegistryBody.partial().extend({ enabled: z.boolean().optional() });
const createConnectionBody = z.object({
	name: z.string().trim().min(1),
	integrationSlug: z.string(),
	authMethodId: z.string(),
	data: z.record(z.string(), z.string()),
});
const updateConnectionBody = z.object({
	name: z.string().trim().min(1).optional(),
	isActive: z.boolean().optional(),
	data: z.record(z.string(), z.string()).optional(),
});
const createInstanceBody = z.object({
	name: z.string().trim().min(1),
	url: z.string().trim().min(1),
	apiKey: z.string().trim().min(1),
});
const importBody = z.object({ credentialIds: z.array(z.string()).max(100) });
const toolSettingsBody = z.object({
	integrationSlug: z.string(),
	changes: z.array(z.object({ key: z.string(), enabled: z.boolean() })).max(500),
});
const startN8nOAuthBody = z.object({
	url: z.string(),
	name: z.string().optional(),
	instanceId: z.string().optional(),
	returnPath: z.string().optional(),
});
const startUpstreamOAuthBody = z.object({
	integrationSlug: z.string(),
	authMethodId: z.string(),
	name: z.string().optional(),
	connectLinkCode: z.string().optional(),
	returnPath: z.string(),
});
const completeLinkBody = z.discriminatedUnion('mode', [
	z.object({
		mode: z.literal('manual'),
		name: z.string().optional(),
		authMethodId: z.string(),
		data: z.record(z.string(), z.string()),
	}),
	z.object({ mode: z.literal('n8n'), instanceId: z.string(), credentialId: z.string() }),
]);
const createTokenBody = z.object({ name: z.string().trim().min(1) });
const activityQuery = z.object({
	agent: z.string().optional(),
	status: z.enum(['success', 'error']).optional(),
	limit: z.coerce.number().int().min(1).max(500).default(100),
});

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
	const result = schema.safeParse(value);
	if (!result.success) {
		const issue = result.error.issues[0];
		throw badRequest(`${issue.path.join('.') || 'body'}: ${issue.message}`);
	}
	return result.data;
}

/** Wraps an async route, so errors reach the error handler. */
const route =
	(handler: (req: Request, res: Response) => unknown) =>
	(req: Request, res: Response, next: NextFunction) => {
		Promise.resolve()
			.then(async () => await handler(req, res))
			.then((body) => {
				if (res.headersSent) return;
				if (body === undefined) res.status(204).end();
				else res.json(body);
			})
			.catch(next);
	};

function param(req: Request, name: string): string {
	const value = req.params[name];
	if (typeof value !== 'string') throw badRequest(`Missing parameter "${name}"`);
	return value;
}

export function createApp(services: AppServices): Express {
	const {
		config,
		store,
		auth,
		registry,
		connections,
		n8n,
		tools,
		connectLinks,
		oauth,
		upstreamOAuth,
	} = services;
	const app = express();
	app.disable('x-powered-by');
	app.use(cookieParser());
	app.use(express.json({ limit: '1mb' }));

	// ---- Public: built-in registry and MCP ----

	app.use(BUILT_IN_REGISTRY_PATH, express.static(n8nRegistryDir, { fallthrough: false }));
	// OAuth for agents: metadata, registration, authorize, token and revoke, at the root.
	const mcpUrl = new URL(`${config.publicUrl}/mcp`);
	app.use(
		mcpAuthRouter({
			provider: oauth,
			issuerUrl: oauth.issuerUrl,
			resourceServerUrl: mcpUrl,
			resourceName: 'n8n Connectors',
		}),
	);
	app.all(
		'/mcp',
		requireBearerAuth({
			verifier: oauth,
			resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
		}),
		route(createMcpHandler({ tools, connectLinks, registry })),
	);

	// ---- Auth ----

	const currentUser = (req: Request): User | undefined => {
		const token: unknown = req.cookies?.[SESSION_COOKIE];
		return auth.resolveSession(typeof token === 'string' ? token : undefined);
	};
	const requireUser = (req: Request): User => {
		const user = currentUser(req);
		if (!user) throw unauthorized();
		return user;
	};
	const requireOwner = (req: Request): User => {
		const user = requireUser(req);
		if (user.role !== 'owner') throw forbidden('Only the owner can manage registries');
		return user;
	};
	const signIn = (res: Response, user: User) => {
		const session = auth.startSession(user);
		res.cookie(SESSION_COOKIE, session.token, {
			httpOnly: true,
			sameSite: 'lax',
			secure: config.publicUrl.startsWith('https://'),
			expires: session.expiresAt,
			path: '/',
		});
		return toUserDto(user);
	};

	app.get(
		'/api/auth/status',
		route((req) => {
			const user = currentUser(req);
			return { setupRequired: auth.setupRequired, user: user ? toUserDto(user) : null };
		}),
	);
	app.post(
		'/api/auth/setup',
		route(async (req, res) => {
			const body = parse(credentialsBody, req.body);
			return signIn(res, await auth.setup(body.email, body.password));
		}),
	);
	app.post(
		'/api/auth/login',
		route(async (req, res) => {
			const body = parse(credentialsBody, req.body);
			return signIn(res, await auth.login(body.email, body.password));
		}),
	);
	app.post(
		'/api/auth/logout',
		route((req, res) => {
			const token: unknown = req.cookies?.[SESSION_COOKIE];
			auth.endSession(typeof token === 'string' ? token : undefined);
			res.clearCookie(SESSION_COOKIE, { path: '/' });
		}),
	);
	app.post(
		'/api/users',
		route(async (req) => {
			requireOwner(req);
			const body = parse(credentialsBody, req.body);
			return toUserDto(await auth.addMember(body.email, body.password));
		}),
	);

	// ---- Registries ----

	const endpointDto = (endpoint: RegistryEndpoint): RegistryEndpointDto => ({
		id: endpoint.id,
		name: endpoint.name,
		url: endpoint.url,
		priority: endpoint.priority,
		enabled: endpoint.enabled,
		builtIn: endpoint.builtIn,
		lastFetchedAt: endpoint.lastFetchedAt,
		lastError: endpoint.lastError,
		entryErrors: endpoint.entryErrors,
		entryCount: endpoint.entries.length,
	});
	const requireEndpoint = (id: string) => {
		const endpoint = store.findEndpoint(id);
		if (!endpoint) throw notFound('Registry');
		return endpoint;
	};

	app.get(
		'/api/registries',
		route((req) => {
			requireUser(req);
			return store.listEndpoints().map(endpointDto);
		}),
	);
	app.post(
		'/api/registries',
		route(async (req) => {
			requireOwner(req);
			const body = parse(createRegistryBody, req.body);
			const endpoint = store.createEndpoint({ ...body, builtIn: false });
			await registry.refreshOne(endpoint.id);
			return endpointDto(requireEndpoint(endpoint.id));
		}),
	);
	app.post(
		'/api/registries/refresh',
		route(async (req) => {
			requireOwner(req);
			await registry.refreshAll();
			return store.listEndpoints().map(endpointDto);
		}),
	);
	app.patch(
		'/api/registries/:id',
		route(async (req) => {
			requireOwner(req);
			const endpoint = requireEndpoint(param(req, 'id'));
			const body = parse(updateRegistryBody, req.body);
			if (endpoint.builtIn && body.url !== undefined && body.url !== endpoint.url) {
				throw badRequest('The URL of the built-in registry cannot change');
			}
			store.updateEndpoint(endpoint.id, body);
			if (body.url !== undefined && body.url !== endpoint.url)
				await registry.refreshOne(endpoint.id);
			else registry.rebuild();
			return endpointDto(requireEndpoint(endpoint.id));
		}),
	);
	app.delete(
		'/api/registries/:id',
		route((req) => {
			requireOwner(req);
			const endpoint = requireEndpoint(param(req, 'id'));
			if (endpoint.builtIn) throw badRequest('The built-in registry cannot be removed');
			store.deleteEndpoint(endpoint.id);
			registry.rebuild();
		}),
	);

	// ---- Catalog ----

	const summary = (integration: ResolvedIntegration): IntegrationSummaryDto => ({
		slug: integration.manifest.slug,
		title: integration.manifest.title,
		description: integration.manifest.description,
		version: integration.manifest.version,
		iconUrl: registry.iconUrl(integration),
		source: integration.source,
		patchedBy: integration.patchedBy,
		actionCount: integration.actions.length,
		hasMcp: Boolean(integration.manifest.mcp),
		hasProxy: Boolean(integration.manifest.proxy?.enabled),
	});

	app.get(
		'/api/catalog',
		route((req): CatalogDto => {
			requireUser(req);
			const catalog = registry.getCatalog();
			return {
				integrations: catalog.integrations.map(summary),
				hidden: catalog.hidden,
				errors: catalog.errors,
			};
		}),
	);
	app.get(
		'/api/catalog/:slug',
		route((req): IntegrationDetailDto => {
			requireUser(req);
			const integration = registry.getIntegration(param(req, 'slug'));
			if (!integration) throw notFound('Integration');
			const { manifest } = integration;
			return {
				...summary(integration),
				baseUrl: manifest.baseUrl ?? null,
				allowedHosts: manifest.allowedHosts,
				auth: manifest.auth,
				actions: integration.actions.map(({ action, origin, change }) => ({
					name: action.name,
					toolName: getActionToolName(manifest.slug, action.name),
					group: action.group,
					title: action.title,
					description: action.description,
					annotations: action.annotations,
					input: action.input,
					method: action.request.method,
					path: action.request.path,
					origin,
					change,
				})),
				removedActions: integration.removedActions,
				mcp: manifest.mcp ?? null,
				mcpRemovedBy: integration.mcpRemovedBy ?? null,
				removedMcpTools: integration.removedMcpTools,
				proxy: manifest.proxy
					? { ...manifest.proxy, toolName: getProxyToolName(manifest.slug) }
					: null,
				n8nCredentialTypes: Object.fromEntries(
					manifest.auth
						.filter(isApiKeyAuthMethod)
						.map((method) => [method.id, getN8nCredentialTypeName(manifest.slug, method.id)]),
				),
			};
		}),
	);

	// ---- Connections ----

	app.get(
		'/api/connections',
		route((req) => connections.list(requireUser(req).id)),
	);
	app.post(
		'/api/connections',
		route((req) => {
			const user = requireUser(req);
			return connections.toDto(connections.create(user.id, parse(createConnectionBody, req.body)));
		}),
	);
	app.patch(
		'/api/connections/:id',
		route((req) => {
			const user = requireUser(req);
			const body = parse(updateConnectionBody, req.body);
			return connections.toDto(connections.update(user.id, param(req, 'id'), body));
		}),
	);
	app.delete(
		'/api/connections/:id',
		route((req) => connections.delete(requireUser(req).id, param(req, 'id'))),
	);
	app.post(
		'/api/connections/:id/test',
		route(async (req) => await connections.test(requireUser(req).id, param(req, 'id'))),
	);
	app.get(
		'/api/connections/:id/mcp-tools',
		route(
			async (req) => await connections.listUpstreamTools(requireUser(req).id, param(req, 'id')),
		),
	);

	// ---- n8n instances ----

	app.get(
		'/api/n8n-instances',
		route((req) => n8n.list(requireUser(req).id)),
	);
	app.post(
		'/api/n8n-instances/start-oauth',
		route(async (req) => {
			const user = requireUser(req);
			return await upstreamOAuth.startN8nInstance(user.id, parse(startN8nOAuthBody, req.body));
		}),
	);
	app.post(
		'/api/n8n-instances',
		route((req) => {
			const user = requireUser(req);
			return n8n.toDto(n8n.create(user.id, parse(createInstanceBody, req.body)));
		}),
	);
	app.delete(
		'/api/n8n-instances/:id',
		route((req) => n8n.delete(requireUser(req).id, param(req, 'id'))),
	);
	app.post(
		'/api/n8n-instances/:id/test',
		route(async (req) => await n8n.test(requireUser(req).id, param(req, 'id'))),
	);
	app.get(
		'/api/n8n-instances/:id/credentials',
		route(async (req) => await n8n.listCredentials(requireUser(req).id, param(req, 'id'))),
	);
	app.post(
		'/api/n8n-instances/:id/import',
		route(async (req) => {
			const user = requireUser(req);
			const body = parse(importBody, req.body);
			return await n8n.importCredentials(user.id, param(req, 'id'), body.credentialIds);
		}),
	);

	// ---- Tools ----

	app.get(
		'/api/tools',
		route(async (req) => {
			const user = requireUser(req);
			const slug = typeof req.query.integration === 'string' ? req.query.integration : '';
			if (!slug) throw badRequest('Pass the integration slug in "integration"');
			return await tools.getIntegrationTools(user.id, slug);
		}),
	);
	app.put(
		'/api/tools/settings',
		route(async (req) => {
			const user = requireUser(req);
			return await tools.updateSettings(user.id, parse(toolSettingsBody, req.body));
		}),
	);

	// ---- Connect links ----

	app.get(
		'/api/connect-links/:code',
		route((req) => connectLinks.get(requireUser(req).id, param(req, 'code'))),
	);
	app.post(
		'/api/connect-links/:code/complete',
		route(async (req) => {
			const user = requireUser(req);
			const body = parse(completeLinkBody, req.body);
			return await connectLinks.complete(user.id, param(req, 'code'), body);
		}),
	);

	// ---- Sign-in to services whose MCP server uses OAuth ----

	app.post(
		'/api/upstream-oauth/start',
		route(async (req) => {
			const user = requireUser(req);
			return await upstreamOAuth.start(user.id, parse(startUpstreamOAuthBody, req.body));
		}),
	);
	app.get(
		'/oauth/upstream/callback',
		route(async (req, res) => {
			res.redirect(await upstreamOAuth.finish(currentUser(req)?.id, req.query));
		}),
	);

	// ---- Agents: MCP info, OAuth approval, connected agents, personal tokens ----

	app.get(
		'/api/mcp-info',
		route((req) => {
			requireUser(req);
			return { mcpUrl: mcpUrl.href };
		}),
	);
	app.get(
		'/api/oauth/requests/:id',
		route((req) => {
			requireUser(req);
			return oauth.getRequest(param(req, 'id'));
		}),
	);
	app.post(
		'/api/oauth/requests/:id/approve',
		route((req) => oauth.decide(param(req, 'id'), requireUser(req).id, true)),
	);
	app.post(
		'/api/oauth/requests/:id/deny',
		route((req) => oauth.decide(param(req, 'id'), requireUser(req).id, false)),
	);
	app.get(
		'/api/agents',
		route((req) => oauth.listAgents(requireUser(req).id)),
	);
	app.delete(
		'/api/agents/:clientId',
		route((req) => oauth.revokeAgent(requireUser(req).id, param(req, 'clientId'))),
	);
	app.get(
		'/api/personal-tokens',
		route((req) => auth.listPersonalTokens(requireUser(req).id)),
	);
	app.post(
		'/api/personal-tokens',
		route((req) => {
			const user = requireUser(req);
			return auth.createPersonalToken(user.id, parse(createTokenBody, req.body).name);
		}),
	);
	app.delete(
		'/api/personal-tokens/:id',
		route((req) => auth.revokePersonalToken(requireUser(req).id, param(req, 'id'))),
	);

	// ---- Activity ----

	app.get(
		'/api/activity',
		route((req) => {
			const user = requireUser(req);
			const query = parse(activityQuery, req.query);
			return store.listToolCalls(user.id, query).map(
				(call): ToolCallDto => ({
					id: call.id,
					agentName: call.agentName,
					tool: call.tool,
					integrationSlug: call.integrationSlug,
					connectionId: call.connectionId,
					status: call.status,
					durationMs: call.durationMs,
					error: call.error,
					createdAt: call.createdAt,
				}),
			);
		}),
	);

	app.use('/api', (_req, _res, next) => next(notFound('Endpoint')));

	// ---- UI ----

	if (existsSync(join(config.uiDir, 'index.html'))) {
		app.use(express.static(config.uiDir, { index: false }));
		app.get('/{*path}', (_req, res) => res.sendFile(join(config.uiDir, 'index.html')));
	}

	// Express needs all four parameters to recognize an error handler.
	app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
		if (error instanceof HttpError) {
			res.status(error.status).json({ message: error.message });
			return;
		}
		// Errors from Express middleware, such as a 404 from the static registry files.
		const status = error instanceof Error && 'status' in error ? error.status : undefined;
		if (typeof status === 'number' && status >= 400 && status < 500) {
			res.status(status).json({ message: status === 404 ? 'Not found' : 'Bad request' });
			return;
		}
		if (error instanceof SyntaxError) {
			res.status(400).json({ message: 'The request body is not valid JSON' });
			return;
		}
		console.error(error);
		res.status(500).json({ message: 'Internal server error' });
	});

	return app;
}
