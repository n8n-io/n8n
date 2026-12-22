import nock from 'nock';

// Global setup runs in the coordinator. Each unit worker needs its own policy.
// Local servers exercise the HTTP client without a connection to an external service.
nock.disableNetConnect();
nock.enableNetConnect(/^(?:localhost|127\.0\.0\.1|\[::1\]|::1)(?::\d+)?$/);
