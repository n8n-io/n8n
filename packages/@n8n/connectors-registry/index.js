const { join } = require('node:path');

/** Directory of the built default n8n registry. */
exports.n8nRegistryDir = join(__dirname, 'dist', 'n8n');

/** Directory of the built example private registry that patches GitHub. */
exports.gheOverlayRegistryDir = join(__dirname, 'dist', 'ghe-overlay');
