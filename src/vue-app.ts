import type { App } from "vue";
import { n8nHtml } from "@n8n/design-system";

/**
 * Sets up each Vue island. Design system components, such as the N8nTabs
 * tooltip, render HTML with `v-n8n-html`, so register the directive globally.
 */
export default function setupApp(app: App) {
  app.directive("n8n-html", n8nHtml);
}
