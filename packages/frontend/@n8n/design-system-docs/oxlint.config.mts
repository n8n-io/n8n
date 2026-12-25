import { frontendConfig } from '@n8n/oxlint-config/frontend';
import { defineConfig } from 'oxlint';

export default defineConfig({
	extends: [frontendConfig],
	options: { typeAware: true },
	ignorePatterns: ['dist/**', '.astro/**'],
	overrides: [
		{
			// Oxlint reads only the frontmatter of an Astro file, so it reports imports that the template uses.
			files: ['**/*.astro'],
			rules: { 'unused-imports/no-unused-imports': 'off' },
		},
	],
});
