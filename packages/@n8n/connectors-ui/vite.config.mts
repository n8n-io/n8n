import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const target = process.env.CONNECTORS_SERVER_URL ?? 'http://localhost:5680';

// The design system resolves from its built `dist`, so this app needs none of its Vite plugins.
export default defineConfig({
	base: '/',
	plugins: [vue()],
	resolve: {
		alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
		dedupe: ['vue', 'vue-router'],
	},
	server: {
		port: 5681,
		strictPort: true,
		// `/oauth/approve` is a page of this app, so only the upstream OAuth callback is proxied.
		proxy: Object.fromEntries(
			[
				'/api',
				'/oauth/upstream',
				'/mcp',
				'/registry',
				'/authorize',
				'/token',
				'/register',
				'/revoke',
				'/.well-known',
			].map((path) => [path, { target, changeOrigin: true }]),
		),
	},
	build: {
		outDir: 'dist',
		emptyOutDir: true,
		// The design system barrel is one large chunk. The app is served locally, so this is fine.
		chunkSizeWarningLimit: 2500,
	},
});
