import { unified } from '@astrojs/markdown-remark';
import mdx from '@astrojs/mdx';
import vue from '@astrojs/vue';
import { defineConfig } from 'astro/config';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import icons from 'unplugin-icons/vite';
import type { Plugin } from 'vite';
import svgLoader from 'vite-svg-loader';

import { lucideIconsPlugin } from '../design-system/src/icons/lucide/vite';

import remarkCodeBlock from './src/plugins/remark-code-block.mjs';
import remarkHeadings from './src/plugins/remark-headings.mjs';

/**
 * Changes named imports from CommonJS sanitize-html into a default import.
 * The design system uses `import x, { defaults } from 'sanitize-html'`, and
 * SSR cannot read named exports from a CommonJS module. The plugin reads the
 * design system source, so it keeps `type` imports as a type-only import.
 */
function sanitizeHtmlInterop(): Plugin {
	const pattern = /import\s+(\w+)\s*,\s*\{([^}]*)\}\s*from\s*["']sanitize-html["'];?/g;
	return {
		name: 'sanitize-html-interop',
		enforce: 'pre',
		transform(code: string, id: string, options?: { ssr?: boolean }) {
			if (!options?.ssr || !id.includes('@n8n/design-system') || !code.includes('sanitize-html')) {
				return null;
			}
			return code.replace(pattern, function rewrite(_: string, defaultName: string, named: string) {
				const parts = named
					.split(',')
					.map((part) => part.trim())
					.filter(Boolean);
				const types = parts.filter((part) => part.startsWith('type '));
				const bindings = parts
					.filter((part) => !part.startsWith('type '))
					.map((part) => {
						const [imported, local = imported] = part.split(/\s+as\s+/);
						return `const ${local.trim()} = ${defaultName}.${imported.trim()};`;
					});
				const typeImport = types.length
					? [`import { ${types.join(', ')} } from "sanitize-html";`]
					: [];
				return [`import ${defaultName} from "sanitize-html";`, ...typeImport, ...bindings].join(
					'\n',
				);
			});
		},
	};
}

/** Design system source folder. The docs use it directly, like Storybook does. */
const designSystemSrc = fileURLToPath(new URL('../design-system/src', import.meta.url));

/** Resolves packages from the `vue` that the docs and the design system use. */
const requireFromVue = createRequire(createRequire(import.meta.url).resolve('vue/package.json'));

/** The ES module build of the `@vue/server-renderer` that this `vue` depends on. */
const vueServerRenderer = requireFromVue.resolve(
	'@vue/server-renderer/dist/server-renderer.esm-bundler.js',
);

/** The `@vue/runtime-dom` package of this `vue`. */
const vueRuntimeDom = dirname(requireFromVue.resolve('@vue/runtime-dom/package.json'));

/**
 * Loads SVG files from the design system source as Vue components.
 * Astro loads a plain `.svg` import as an image, and `vite-svg-loader` only gets the file when
 * the import has the `?component` query.
 */
function designSystemSvgComponents(): Plugin {
	return {
		name: 'design-system-svg-components',
		enforce: 'pre',
		async resolveId(source, importer, options) {
			if (!source.endsWith('.svg') || !importer?.startsWith(designSystemSrc)) {
				return null;
			}
			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
			return resolved ? `${resolved.id}?component` : null;
		},
	};
}

/**
 * Bundles all dependencies when the build prerenders pages, so every import of `vue` goes through
 * the aliases below and gets the same runtime. Only for builds: the dev server cannot load a
 * prerender environment that bundles CommonJS dependencies.
 */
function bundlePrerenderDependencies(): Plugin {
	return {
		name: 'bundle-prerender-dependencies',
		config(_, { command }) {
			if (command !== 'build') return;
			/** The component reference runs the TypeScript compiler, which loads its own files from disk. */
			const external = ['typescript', 'vue-component-meta'];
			return { environments: { prerender: { resolve: { noExternal: true, external } } } };
		},
	};
}

export default defineConfig({
	markdown: { processor: unified({ remarkPlugins: [remarkCodeBlock, remarkHeadings] }) },
	integrations: [mdx(), vue({ appEntrypoint: '/src/vue-app.ts' })],
	vite: {
		/** The design system source needs the same plugins as its own build. */
		plugins: [
			sanitizeHtmlInterop(),
			designSystemSvgComponents(),
			bundlePrerenderDependencies(),
			lucideIconsPlugin(),
			icons({ compiler: 'vue3', autoInstall: true }),
			svgLoader({
				svgoConfig: {
					plugins: [
						{
							name: 'preset-default',
							params: { overrides: { cleanupIds: false, removeViewBox: false } },
						},
					],
				},
			}),
		],
		resolve: {
			// The design system tsconfig maps Element Plus to declaration files, not runtime modules.
			tsconfigPaths: false,
			/**
			 * Resolve `@n8n/design-system` to its source, so docs show uncommitted changes and
			 * reload when the design system changes. Demos keep the public import paths.
			 */
			alias: [
				{ find: /^@n8n\/design-system$/, replacement: `${designSystemSrc}/index.ts` },
				{ find: /^@n8n\/design-system\/(.*)$/, replacement: `${designSystemSrc}/$1` },
				/**
				 * The root `pnpm-workspace.yaml` overrides `@vue/server-renderer` to a newer version than
				 * `vue`, and the renderer then imports a second Vue runtime. Server rendering fails with
				 * two runtimes, so Vite loads the renderer and gives it the runtime of `vue`.
				 */
				{ find: /^vue\/server-renderer$/, replacement: vueServerRenderer },
				{ find: /^@vue\/runtime-dom$/, replacement: vueRuntimeDom },
			],
		},
		ssr: { noExternal: ['@vue/server-renderer'] },
	},
});
