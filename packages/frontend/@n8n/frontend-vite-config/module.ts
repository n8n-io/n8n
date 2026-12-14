// The vitest config of a frontend module (`packages/modules/<name>/frontend`). The shell bundles
// modules from source, so only vitest reads a module's `vite.config.ts`.
//
// This file is apart from `index.ts`: `editor-ui/vite.config.mts` imports `index.ts` and must
// resolve with no build step, but `@n8n/vitest-config` loads from `dist`. The import of `index.ts`
// uses the package name, because a relative import needs a `.ts` specifier (see `index.ts`).
import vue from '@vitejs/plugin-vue';
import { frontendAliases, svgLoaderOptions } from '@n8n/frontend-vite-config';
import { vitestConfig } from '@n8n/vitest-config/frontend';
import { fileURLToPath } from 'node:url';
import icons from 'unplugin-icons/vite';
import { defineConfig, mergeConfig } from 'vite';
import svgLoader from 'vite-svg-loader';

const packagesDir = fileURLToPath(new URL('../../../', import.meta.url));

export const frontendModuleViteConfig = () =>
	mergeConfig(
		defineConfig({
			// The icon set of `@n8n/design-system` uses two things that Vite does not handle by itself:
			// `~icons/lucide/*` virtual modules and `./custom/*.svg` components. A module reads
			// design-system from source, so it must have both plugins. Without `svgLoader`, an `.svg`
			// import is a data-URI string. Vue then renders it as a tag name, and jsdom rejects it.
			// `src/__tests__/design-system-icons.test.ts` in each module tests both plugins. A module
			// with no `.vue` file gets the plugins too. They have no effect there.
			plugins: [
				vue(),
				// Off, so that a test never goes to the network for a missing collection. The
				// collection comes from the `@iconify/json` devDependency of the module.
				icons({ compiler: 'vue3', autoInstall: false }),
				svgLoader(svgLoaderOptions),
			],
			resolve: {
				// The same platform map that the editor-ui dev server uses. A test then resolves
				// `@n8n/stores/...` from source, not from a stale `dist`. When the two disagreed, 1,111
				// specifiers were on the wrong side of the src/dist line. Sibling modules are not in
				// this map on purpose: a cross-module import must not resolve.
				alias: frontendAliases(packagesDir),
			},
		}),
		vitestConfig,
	);
