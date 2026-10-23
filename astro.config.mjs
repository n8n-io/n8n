import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import { unified } from '@astrojs/markdown-remark';
import vue from '@astrojs/vue';

import remarkCodeBlock from './src/plugins/remark-code-block.mjs';

export default defineConfig({
  markdown: { processor: unified({ remarkPlugins: [remarkCodeBlock] }) },
  integrations: [mdx(), vue()],
});
