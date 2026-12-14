import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import icons from 'unplugin-icons/vite';
import svgLoader from 'vite-svg-loader';
import { defineConfig, mergeConfig } from 'vite';
import { frontendAliases } from '@n8n/frontend-vite-config';
import { vitestConfig } from '@n8n/vitest-config/frontend';

const packageDir = fileURLToPath(new URL('.', import.meta.url));
const packagesDir = resolve(packageDir, '..', '..', '..');

export default mergeConfig(
	defineConfig({
		// Design-system source needs plugins for virtual icons and custom SVG components.
		plugins: [
			vue(),
			// Off, so a test never reaches the network for a missing collection. The collection
			// comes from the `@iconify/json` devDependency instead.
			icons({ compiler: 'vue3', autoInstall: false }),
			svgLoader({
				svgoConfig: {
					plugins: [
						{
							name: 'preset-default',
							params: {
								overrides: {
									// The icons rely on their ids, and on a viewBox to stay scalable.
									cleanupIds: false,
									removeViewBox: false,
								},
							},
						},
					],
				},
			}),
		],
		resolve: {
			// Exclude sibling modules to keep their imports from resolving in tests.
			alias: frontendAliases(packagesDir),
		},
	}),
	vitestConfig,
);
