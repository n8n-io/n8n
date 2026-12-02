const { GymAdmin } = require('./dist/modules/mcp-guard/gym-admin.js');
const { createStatelessMcpCaller } = require('./dist/modules/mcp-guard/mcp-upstream.js');
const { LINEAR_PROFILE: p } = require('./dist/modules/mcp-guard/services.js');
const port = process.argv[2]; const T = 'bench-' + Date.now(); const out = [];
const lap = async (l, fn) => { const t = Date.now(); try { await fn(); } catch (e) {} out.push(`${l} ${Date.now() - t}`); };
(async () => {
  const admin = new GymAdmin('http://127.0.0.1:' + port);
  await lap('create', () => admin.createTenant(T)); await lap('seed', () => admin.seed(T, p.placeholderSeed));
  let tok; await lap('cred', async () => { tok = await admin.issueMcpCredential(T, p.name, p.credentialKind, p.credentialField); });
  const gym = createStatelessMcpCaller(`http://127.0.0.1:${port}/mcp`, tok, { Host: p.host });
  await lap('mcp-call', () => gym.callTool('list_issues', {})); await lap('seed2', () => admin.seed(T, p.placeholderSeed));
  await lap('mcp-call', () => gym.callTool('list_issues', {})); await lap('del', () => admin.deleteTenant(T));
  console.log(out.join(' | '));
})();
