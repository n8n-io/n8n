import { loadConfig } from './config';
import { createServices } from './server';

async function main() {
	const config = loadConfig();
	const { services, app, close } = createServices(config);

	services.registry.ensureBuiltIn();
	await services.registry.refreshAll();
	const { integrations, errors } = services.registry.getCatalog();
	console.log(`Loaded ${integrations.length} integrations`);
	for (const error of errors) {
		console.warn(`Registry "${error.endpointName}", integration "${error.slug}": ${error.message}`);
	}

	const server = app.listen(config.port, () => {
		console.log(`n8n Connectors is running at ${config.publicUrl}`);
		console.log(`Data directory: ${config.dataDir}`);
	});

	const shutdown = () => {
		server.close();
		void close().finally(() => process.exit(0));
	};
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

void main().catch((error: unknown) => {
	console.error(error);
	process.exit(1);
});
