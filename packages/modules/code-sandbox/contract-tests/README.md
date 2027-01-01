# Task API v1 contract tests

These tests use the same `@n8n/sandbox-client` as the code sandbox module. The
SDK sends the requests and reads the event stream. The adapter only converts
JavaScript to the input format of the test runtime. The suite needs Vitest 4,
so it has a separate workspace package and does not run with the unit tests.

## Run locally

Use a disposable service, not a production instance. The tests create and
delete sandboxes and run tasks until cancellation or timeout. Allow space for
two 384 MiB sandboxes. Use the same release for the API, runner, sandbox and
code base images. Use service 1.21.0 with contract suite 2.0.0.

1. Follow the [local service prerequisites](https://github.com/n8n-io/n8n-sandbox-service/blob/service/v1.21.0/docs/development.md#running-locally).
   In a separate terminal, build and start the stack from the pinned release:

   ```sh
   git clone --depth 1 --branch service/v1.21.0 https://github.com/n8n-io/n8n-sandbox-service.git
   cd n8n-sandbox-service
   make up
   ```

   Wait for the runner to report that the sandbox images are ready. The stack
   publishes the n8n-js test runtime (0.0.0-e2e) and uses the test key below.

2. From the n8n repository root, run:

   ```sh
   pnpm install --frozen-lockfile
   SANDBOX_API_KEY=test pnpm --filter @n8n/code-sandbox-contract-tests test:contract
   ```

   To use another test stack, set SANDBOX_URL (default http://localhost:8080),
   SANDBOX_API_KEY and SANDBOX_RUNTIME_VERSION. The runtime must read the code
   property of task.json and return a result and console output.

3. Stop the stack with Ctrl+C and run `make down` in the service repository.

## Update the suite

1. Select a [contract-tests/vX.Y.Z release](https://github.com/n8n-io/n8n-sandbox-service/releases).
   In this package's `package.json`, replace the version in both the release
   tag and the tarball filename. Do not use a moving URL.
2. Run `pnpm install` from the n8n root. Check that `pnpm-lock.yaml` contains
   the release URL and its integrity hash. Run the suite and commit both files.
