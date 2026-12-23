import { MockAgent, setGlobalDispatcher } from 'undici';

process.env.TZ = 'UTC';

// Block real fetch calls without replacing XMLHttpRequest, which Mirage uses.
const agent = new MockAgent();
agent.disableNetConnect();
agent.enableNetConnect(/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/);
setGlobalDispatcher(agent);
