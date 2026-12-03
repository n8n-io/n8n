FROM node:24-bookworm-slim@sha256:c0a93797ee78814ae6d32fcca2561fdbbe423149c3f5389aad32d86e9fd85bd4 AS base

FROM base AS dependencies
WORKDIR /workspace
COPY --from=workspace . .
RUN npm install --ignore-scripts --no-audit --no-fund --package-lock=false \
    && rm -f node_modules/.package-lock.json

FROM scratch AS volume
COPY --from=dependencies /workspace/ /

FROM base AS smoke
WORKDIR /workspace
COPY smoke-workflow.ts.fixture workflow.ts
RUN --network=none --mount=type=bind,from=bundle,target=/bundle <<'SH'
set -eu
cp /bundle/package.json /bundle/tsconfig.json /bundle/build.mjs /bundle/workflow-diagnostics.mts .
ln -s /bundle/node_modules node_modules
node_modules/.bin/tsc --version
if ! node --import tsx build.mjs ./workflow.ts > result.json; then
    cat result.json >&2
    exit 1
fi
node -e 'const result = require("./result.json"); if (!result.success || result.workflow.nodes[0]?.type !== "n8n-nodes-base.manualTrigger") throw Error(JSON.stringify(result))'
SH
