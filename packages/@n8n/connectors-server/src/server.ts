import { join } from 'node:path';

import type { Express } from 'express';

import { OAuthProvider } from './auth/oauth-provider';
import type { Config } from './config';
import { SecretBox } from './crypto';
import { Database } from './db/database';
import { Store } from './db/store';
import { Executor } from './execution/executor';
import { UpstreamMcpPool } from './execution/upstream-mcp';
import { type AppServices, createApp } from './http/app';
import { RegistryService } from './registry/registry.service';
import { AuthService } from './services/auth.service';
import { ConnectionService } from './services/connection.service';
import { N8nService } from './services/n8n.service';
import { ConnectLinkService } from './services/connect-link.service';
import { ToolService } from './services/tool.service';
import { UpstreamOAuthService } from './services/upstream-oauth.service';

export interface ConnectorsServer {
	services: AppServices;
	app: Express;
	close(): Promise<void>;
}

/** Wires all services together. The database path defaults to the data directory. */
export function createServices(
	config: Config,
	dbPath = join(config.dataDir, 'connectors.sqlite'),
): ConnectorsServer {
	const db = new Database(dbPath);
	const store = new Store(db);
	const secrets = new SecretBox(config.encryptionKey);
	const executor = new Executor({
		timeoutMs: config.requestTimeoutMs,
		maxResponseBytes: config.maxResponseBytes,
	});
	const upstream = new UpstreamMcpPool();
	const registry = new RegistryService(store, config);
	const connections = new ConnectionService(store, secrets, config, registry, executor, upstream);
	const n8n = new N8nService(store, secrets, registry, connections, config);
	const connectLinks = new ConnectLinkService(store, config, registry, connections);
	connectLinks.n8n = n8n;
	const tools = new ToolService(
		store,
		config,
		registry,
		connections,
		executor,
		upstream,
		connectLinks,
	);
	const auth = new AuthService(store);
	const oauth = new OAuthProvider(store, config);
	const upstreamOAuth = new UpstreamOAuthService(
		store,
		secrets,
		config,
		registry,
		connections,
		connectLinks,
	);
	upstreamOAuth.n8n = n8n;

	const services: AppServices = {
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
	};
	return {
		services,
		app: createApp(services),
		async close() {
			await upstream.closeAll();
			db.close();
		},
	};
}
