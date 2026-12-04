import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import { unified } from '@astrojs/markdown-remark';
import vue from '@astrojs/vue';

import remarkCodeBlock from './src/plugins/remark-code-block.mjs';
import remarkHeadings from './src/plugins/remark-headings.mjs';

/**
 * Changes named imports from CommonJS sanitize-html into a default import.
 * The design system uses `import x, { defaults } from 'sanitize-html'`, and
 * SSR cannot read named exports from a CommonJS module.
 */
function sanitizeHtmlInterop() {
  const pattern = /import\s+(\w+)\s*,\s*\{([^}]*)\}\s*from\s*["']sanitize-html["'];?/g;
  return {
    name: 'sanitize-html-interop',
    enforce: 'pre',
    transform(code, id, options) {
      if (!options?.ssr || !id.includes('@n8n/design-system') || !code.includes('sanitize-html')) {
        return null;
      }
      return code.replace(pattern, function rewrite(_, defaultName, named) {
        const bindings = named
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => {
            const [imported, local = imported] = part.split(/\s+as\s+/);
            return `const ${local.trim()} = ${defaultName}.${imported.trim()};`;
          });
        return [`import ${defaultName} from "sanitize-html";`, ...bindings].join('\n');
      });
    },
  };
}

export default defineConfig({
  markdown: { processor: unified({ remarkPlugins: [remarkCodeBlock, remarkHeadings] }) },
  integrations: [mdx(), vue({ appEntrypoint: '/src/vue-app.ts' })],
  vite: {
    plugins: [sanitizeHtmlInterop()],
    optimizeDeps: {
      /**
       * Pre-bundle the design system with its CommonJS deps (sanitize-html,
       * xss, dayjs, ...), so Vite gives them a default export.
       */
      include: ['@n8n/design-system'],
    },
    ssr: {
      /**
       * Let Vite transform the design system during SSR. Node cannot read
       * named exports, such as `defaults`, from CommonJS sanitize-html.
       */
      noExternal: ['@n8n/design-system'],
    },
    environments: {
      /** The build prerenders pages in this environment, not in `ssr`. */
      prerender: { resolve: { noExternal: ['@n8n/design-system'] } },
    },
  },
});
