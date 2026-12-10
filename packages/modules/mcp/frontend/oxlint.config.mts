import { frontendModuleConfig } from '@n8n/oxlint-config/frontend-module';
import { defineConfig } from 'oxlint';

export default defineConfig({
	extends: [frontendModuleConfig],
	options: { typeAware: true },
});
