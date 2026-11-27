import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import { unified } from '@astrojs/markdown-remark';
import vue from '@astrojs/vue';

import remarkCodeBlock from './src/plugins/remark-code-block.mjs';
import remarkHeadings from './src/plugins/remark-headings.mjs';

export default defineConfig({
  markdown: { processor: unified({ remarkPlugins: [remarkCodeBlock, remarkHeadings] }) },
  integrations: [mdx(), vue()],
  vite: {
    optimizeDeps: {
      /**
       * Pre-bundle the design system with its CommonJS deps (sanitize-html,
       * xss, dayjs, ...), so Vite gives them a default export.
       */
      include: ['@n8n/design-system'],
    },
  },
});
