## Workflow level OTEL
This module enables workflow level telemetry

The module plugs into n8n to add tracing. The process-wide OTel setup lives outside the module, in `packages/cli/src/observability/`.

It is based upon and an extension of the work done in the community by:
@gabrielhmsantos - https://github.com/gabrielhmsantos/n8n-tracekit

### Testing
Given OTEL often involves events triggered from elsewhere within the n8n system integration testing is preferred.

### Attributes
All attributes are listed in `otel.constants.ts`

### Global API ownership

n8n sets up OTel once at startup, right after Sentry, in every n8n process. The setup lives in
`packages/cli/src/observability/`. The task runner has no OTel.

Only these tracers export spans:

| Tracer name                                             | Exports when                                   |
| ------------------------------------------------------- | ---------------------------------------------- |
| `n8n-workflow`, `@n8n/agents`, `n8n-expression-runtime` | always                                         |
| `''` (Daytona)                                          | `N8N_DAYTONA_TRACING_ENABLED=true`             |
| `@microsoft/agents-telemetry`, `Agent365Sdk`            | `N8N_MICROSOFT_AGENT_365_TRACING_ENABLED=true` |
| `n8n-mcp`, only to Sentry                               | `N8N_INTERNAL_SENTRY_TRACES_ENABLED=true`      |

- A change to the OTel settings applies without a restart. The opt-in env vars above need one.
- `OTEL_SDK_DISABLED=true` turns off all of OTel.
- When another OTel setup is already registered at startup, for example with
  `NODE_OPTIONS=--require @opentelemetry/auto-instrumentations-node/register`, n8n does not
  replace it. Workflow spans then go to that setup, and the n8n OTel settings have no effect.
  n8n turns off only the tracers of the internal sources there.
- Workflow spans never join a trace that is active in the process. An inbound `traceparent`
  header still sets the parent.
- n8n sends `traceparent` on outbound requests only when OTel is on and
  `N8N_OTEL_TRACES_INJECT_OUTBOUND=true`.

`OTEL_*` env vars fill in what the n8n settings do not set:

- n8n ignores `OTEL_SERVICE_NAME`, `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER` and
  `OTEL_LOGS_EXPORTER`. The n8n OTel export also ignores `OTEL_TRACES_SAMPLER_ARG`, and logs a
  warning when it is set. `OTEL_PROPAGATORS` applies: see
  [Outbound propagation](#outbound-propagation).
- These apply: `OTEL_TRACES_SAMPLER` (see [Sampling](#sampling)), `OTEL_RESOURCE_ATTRIBUTES`,
  `OTEL_NODE_RESOURCE_DETECTORS`, the `OTEL_EXPORTER_OTLP_*` certificate, timeout and
  compression variables, `OTEL_BSP_*`, extra header keys from `OTEL_EXPORTER_OTLP_HEADERS`, and
  `OTEL_LOG_LEVEL` (default `warn`).

### Internal Sentry route

This route sends selected traces of n8n's own features to the Sentry project in
`N8N_SENTRY_DSN`. n8n engineers read these traces. They do not go to the OpenTelemetry endpoint,
and the OTel settings and `OTEL_*` variables of that export do not change the route.
`OTEL_SDK_DISABLED=true`, or another registered OTel setup, turns the traces off. The metrics
continue.

- The switch is `N8N_INTERNAL_SENTRY_TRACES_ENABLED`. It is off by default. A change needs a
  restart.
- The route stops when Sentry error reporting stops.
- The same switch turns on the metrics of `InternalMetrics`. The Sentry SDK sends them, because
  Sentry does not accept metrics over OTLP. n8n does not sample them. A metric has the trace ID of
  its MCP trace. n8n samples the traces, so Sentry does not have the trace of each metric.
- A root span of the kind `SERVER` replaces the span that the Sentry SDK has for the same request,
  so n8n does not send the span of the SDK. A request without a root span keeps the span of the
  SDK. Examples are a rate-limited request, a CORS preflight, and each request while the route is
  off.
- A trace is complete when its first span ends. Then the rule of the source keeps or drops the
  whole trace. A child that starts later follows the same decision.
- The sources are in `internal-sentry-sources.ts`. Each source has a tracer name and a rule that
  gets the finished trace.
- The `n8n-mcp` rule keeps a trace with a failed span, a tool call of 5 seconds or longer, another
  request of 1 second or longer, and 5% of the other traces. The span of a tool that still runs after the answer counts as failed.
- A stream for notifications (`subscriptions/listen`) stays open, so the `n8n-mcp` rule never
  counts it as slow.
- `N8N_INTERNAL_SENTRY_KEEP_ALL_CUSTOM_MCP_TRACES=true` keeps the trace of each request to a
  custom MCP server. It is off by default. It is for the internal instance.
- The span of an MCP tool call has the arguments and the result as JSON. n8n first removes the
  values of fields with secret names, and then cuts long values at 8,000 characters. A secret in
  free text can pass. n8n never records request headers.
- The route holds at most 10,000 spans of open traces, and at most 10,000 spans that wait for
  Sentry. Above the first limit, it drops the oldest open traces. Above the second limit, it
  drops the new trace. It drops a trace as a whole, but it drops a span alone when that span ends
  after its kept trace and does not fit. n8n logs the total of dropped traces at most once a
  minute.
- The route is temporary. It stays until the pipeline supports several destinations.

Rules for a source:

- Use only `@opentelemetry/api`, with the tracer name of the source.
- Do not keep a span of the source active when you start a workflow or an agent. Add a span link
  instead.
- Set the status to error for a failure. Leave it unset for a success.
- For `n8n-mcp`, set `mcp.method.name` on the root span. The rule reads it. Create the spans with
  `McpObservability` from `@n8n/backend-services/observability`, and take attribute names from
  `MCP_ATTR`.
- Put error details in span attributes. Sentry drops span events.
- Limit the size of attribute values. The route does not limit it.
- Do not set `server.address`, `n8n.instance.id`, `sentry.release` or `sentry.environment`. The
  route sets them.
- Do not record message content without approval.
- Ask Governance & Observability before you add a source.

### Outbound propagation

During an execution, n8n adds the W3C trace context to the requests it sends. The service that
n8n calls can then continue the trace.

There are two ways to add the headers:

- `httpRequest`, `request` and their credential variants (`httpRequestWithAuthentication`,
  `requestWithAuthentication` and the paginated helper) add them for you. A node that uses these
  helpers needs no code.
- A node with its own HTTP transport calls `helpers.getTraceHeaders()` and adds the result to
  its request. The MCP client nodes do this, because the MCP SDK opens its own connection. The
  helper is public, so a community node can use it too.

`getTraceHeaders()` returns the headers the propagator writes: `traceparent`, also `tracestate`
when the trace has one, and `baggage` when the execution has caller baggage or the
`otel.configure` hook adds entries (see below). It returns an empty object when the propagator
writes nothing, and when no execution runs. Use the result without a guard.

Both ways write every outbound header with the global propagator. `ExecutionLevelTracer` puts
the caller baggage on the context it hands that propagator, so one writer produces the whole
header set. When another OTel setup is already registered, its propagator stays in control, and
n8n sends the headers of that setup.

`N8N_OTEL_TRACES_INJECT_OUTBOUND` decides whether n8n adds any header at all. It is the one
switch an operator has for "n8n may put tracing headers on my outbound calls", so no header
goes around it. `OTEL_PROPAGATORS` names the headers n8n writes while the switch is on:

| `N8N_OTEL_TRACES_INJECT_OUTBOUND` | `OTEL_PROPAGATORS`      | Headers                                |
| --------------------------------- | ----------------------- | -------------------------------------- |
| off                               | anything                | none                                   |
| on                                | not set                 | `traceparent`, `tracestate`, `baggage` |
| on                                | `tracecontext`          | `traceparent`, `tracestate`            |
| on                                | `baggage`               | `baggage`                              |
| on                                | `none`                  | none                                   |

`tracestate` goes out only when the trace has one, and `baggage` only when the execution has
entries.

`OTEL_PROPAGATORS` is the standard OpenTelemetry variable, and n8n takes the default the
specification gives, `tracecontext,baggage`. It carries two names: `tracecontext` writes
`traceparent` and `tracestate`, `baggage` writes `baggage`. n8n reads a name whatever its case,
registers a repeated name once, and logs a warning for a name it does not carry, such as `b3`,
before leaving it out. n8n reads the variable once at startup, so a change needs a restart.

`ExecutionLevelTracer` and `caller-baggage.ts` keep private W3C propagators only to read and
write the trace context and the baggage saved on the execution row, which must work when
outbound headers are off.

Both ways obey these rules:

- **Read the headers for each request.** They name the span that is active now. A transport
  that stays open serves many spans, so a value read at connect names the wrong span later.
- **A trace header replaces a header of the same name**, whatever the node set. One rule covers
  every path, so a new path does not have to repeat it.
- **The headers follow a redirect**, also across origins. A trace id is not a credential. On
  the MCP path, n8n first checks each hop against the credential allowlist and the egress
  filter.
- **A failure never stops the request.** The request goes out without the headers, and n8n
  logs a warning.

### Sampling

`OTEL_TRACES_SAMPLER` chooses the sampler of the n8n OTel export. The rate is the trace sample
rate: `N8N_OTEL_TRACES_SAMPLE_RATE` or the saved setting.

| `OTEL_TRACES_SAMPLER`      | Sampler                                                  |
| -------------------------- | -------------------------------------------------------- |
| not set                    | `ParentBased(root: TraceIdRatioBased(rate))`, as in 2.47 |
| `always_on`                | `AlwaysOn`                                               |
| `always_off`               | `AlwaysOff`                                              |
| `traceidratio`             | `TraceIdRatioBased(rate)`, as in 2.46                    |
| `parentbased_always_on`    | `ParentBased(root: AlwaysOn)`                            |
| `parentbased_always_off`   | `ParentBased(root: AlwaysOff)`                           |
| `parentbased_traceidratio` | `ParentBased(root: TraceIdRatioBased(rate))`             |

- n8n reads the variable one time at startup, so a change needs a restart. Write the name in
  lower case and without spaces, as the OTel SDK requires. Set the same value on the main,
  worker and webhook processes.
- A change of the sample rate in the settings applies without a restart and keeps the sampler.
- n8n logs one line at startup in each of these cases:
  - A value that n8n does not support, such as `jaeger_remote`, `parentbased_jaeger_remote`,
    `xray` or `ALWAYS_ON`: a warning. n8n then uses the default sampler.
  - A sampler that does not use a rate, such as `always_on`: an info line that says the sample
    rate has no effect.
    The settings page then disables the trace sample rate field.
  - `OTEL_TRACES_SAMPLER_ARG` is set: a warning that the n8n OTel export ignores it.
- n8n does not log the messages of the OTel SDK about `OTEL_TRACES_SAMPLER` and
  `OTEL_TRACES_SAMPLER_ARG`. These messages name a fallback that the n8n OTel export does not
  use.
- The same sampler decides which Microsoft Agent 365 spans go to the OTLP endpoint of the n8n
  settings. When another OTel setup is registered first, n8n applies no sampler.

The variable does not apply to all of n8n. The two tracer providers of `@n8n/agents`
(`createLangSmithTracer` and `createOtlpTracer`) get no sampler from n8n, so the OTel SDK applies
`OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG` to them with its own rules: the ratio comes
from `OTEL_TRACES_SAMPLER_ARG`, and a value that the SDK does not support gives
`parentbased_always_on`. With `always_off`, the n8n Assistant sends no LangSmith traces.

Up to 2.46, the sampler was `TraceIdRatioBased(rate)`. From 2.47.0, it is
`ParentBased(root: TraceIdRatioBased(rate))`, so the sampled flag of an inbound `traceparent`
header decides. A webhook call with a `traceparent` that ends in `-00` exports no spans. Set
`OTEL_TRACES_SAMPLER=always_on` to export a span for each execution.

`always_on` and `traceidratio` ignore the sampled flag of the caller, so a backend can show the
n8n span without its parent. With the default sampler, the sample rate applies only to calls
without a `traceparent`.

### Execution identity

Workflow and node spans carry `n8n.execution.id`, `n8n.workflow.id`, `n8n.workflow.name`,
`n8n.project.id` and `n8n.project.name`. Only team projects get a name, because a personal
project name holds the user's name and email.

- `ExecutionLevelTracer` builds the identity once for each execution segment and puts it in
  the parent context under a private context key.
- `ExecutionIdentitySpanProcessor` copies the identity from that key to each span at start.
  It never reads baggage: a caller can send `n8n.*` entries in an inbound `baggage` header,
  but cannot write the private key.
- The tracer never makes this context active. `getActiveContext` returns the span only.
- Each segment of an execution builds the identity from the current workflow name and
  project, because a workflow can be renamed or moved during a wait. A later segment runs
  the workflow saved at the start, so it reads the current name from the database.
- The identity is saved as an object in `tracingContext.identity`. A resume reads it only
  when the project lookup fails. A reconstructed crash span reads it, so it shows the
  identity of the last segment.

This key is n8n's single source of truth for the execution identity. n8n never puts the
identity in outbound baggage.

### Caller baggage

n8n can forward the W3C `baggage` header of a webhook call to the requests that the execution
sends. A downstream service can then put the same entries, for example a tenant id, on its own
telemetry.

Baggage has no setting of its own. It is one of the names in `OTEL_PROPAGATORS`, so
[Outbound propagation](#outbound-propagation) decides whether it goes out. It also needs OTel
on, because the entries are kept on the workflow span.

**Inbound.** The webhook reads `baggage` next to `traceparent`, also when no `traceparent` is
sent. The otel module reads it through its module context (`extractInboundBaggage`), so the
webhook code does not load the module. n8n reads the header only when OTel and outbound
injection are both on. The row can still hold entries that `OTEL_PROPAGATORS` keeps off the wire.

`toCallerBaggage` parses the header with the OpenTelemetry `W3CBaggagePropagator`, which
drops an entry it cannot read and applies the SDK limits: 180 entries, 4096 bytes for one entry,
8192 bytes in total. n8n then drops every entry whose key starts with `n8n.`, compared after
percent-decoding and whatever its case, so `n8n%2Efoo` and `N8N.Foo` cannot hide it. The result
is written back in W3C form, so a percent-encoded value can come back normalized.

**Outbound.** `ExecutionLevelTracer` runs the same parser on the saved string when the workflow
span starts, so a forged `n8n.` entry stays off the wire even if a row holds one.

**Persistence.** The result is saved in `tracingContext.baggage` on the execution: once when
the row is created, then again at the start of each segment. A queue-mode worker and a resume
after a Wait node read that row, so they send the same baggage. `OTEL_PROPAGATORS` is read
later, when the headers go out, so a row saved under `OTEL_PROPAGATORS=tracecontext` holds
baggage that nothing sends. The public API does not return it.

**Nested runs.** A sub-workflow and an error workflow read the parent's saved context, so they
send the caller baggage as the parent does. Both handle the run the caller started, and both
already keep the parent's `traceparent`, so a downstream service would otherwise see the trace
without the entries that explain it.

### Span hierarchy

```mermaid
graph TD
  W["workflow.execute"] --> TR["node.execute: Chat Trigger"]
  W --> A["node.execute: AI Agent"]
  A --> M["node.execute: Chat Model"]
  A --> MEM["node.execute: Memory"]
  A --> MCP["node.execute: MCP Client Tool"]
  MCP --> S["MCP server spans (traceparent from the tool span)"]
  W --> N["node.execute: next main node"]
```

A node span is a child of the span of the node in `taskData.source[0]` when both of these
are true:

- The node has a non-main connection to that node.
- The span of that node is open.

Else the node span is a child of `workflow.execute`. This rule covers chat models, memory,
output parsers and tools, and the tools that AI Agent version 3 runs as engine requests. A main
node has no non-main connection to its upstream node, so it never nests.

An outbound `traceparent` from a nested tool carries the span of the tool. A sub-workflow still
parents on the workflow span of its caller.

After a wait or a suspension, an AI Agent version 3 has no span in the new segment. Its later
tool and model spans are children of `workflow.execute`.

The span map keys node spans by node name. When a run starts while a span of the same node name
is open, n8n ends the old span with `n8n.node.termination_reason` set to
`replaced_by_concurrent_run`, so the children of the old span keep an exported parent.

### Start marker spans

A span leaves n8n only when it ends. A marker span tells a trace backend that an execution
or a node started, before the real span ends.

| Environment variable                       | Default | Marker                                       |
| ------------------------------------------ | ------- | -------------------------------------------- |
| `N8N_OTEL_TRACES_EMIT_WORKFLOW_START_SPAN` | `false` | `workflow.execute.started` under each workflow span |
| `N8N_OTEL_TRACES_EMIT_NODE_START_SPAN`     | `false` | `node.execute.started` under each node span   |

- A marker is a child of the span that it announces. Its duration is 0 ms.
- A marker has the start attributes of its parent and the execution identity. The node
  marker does not have node custom tags, because n8n sets them when the node ends.
- Each `workflow.execute` span gets one workflow marker. A resume after a Wait node starts a
  new segment with its own `workflow.execute` span.
- In queue mode, main and the worker each send a `workflow.execute` span for each segment,
  so each segment gets two workflow markers. The marker from main shows when main queued the
  execution. The marker from the worker shows when the worker started it. The resource
  attribute `n8n.instance.role` (`main` or `worker`) tells them apart.
- The node marker follows the rules of `node.execute`. With
  `N8N_OTEL_TRACES_INCLUDE_NODE_SPANS=false`, no node marker exists. The node flag doubles
  the number of node spans.
- Both flags follow `N8N_OTEL_TRACES_PRODUCTION_ONLY`. Set them on workers too.
- A marker that fails logs a warning. It does not stop the real span or the execution.

### Custom attribute prefixes

n8n adds a prefix to the keys of custom telemetry tags: `n8n.project.custom.`,
`n8n.workflow.custom.` and `n8n.node.custom.`. `N8N_OTEL_TRACES_CUSTOM_ATTRIBUTE_PREFIXES`
replaces them with a JSON object, for example `{"project":"","node":""}`.

- An empty string removes the prefix for that level. A level that is left out keeps its default.
- An invalid value logs a warning, and n8n uses the default prefixes.
- When keys collide, the more specific level wins: node, then workflow, then project.
- n8n compares the key after it adds the prefix. If that key matches a built-in key in `ATTR`, n8n drops it and keeps the built-in value. The reserved keys are `service.name`, `service.version` and each `n8n.*` key in `ATTR`, and n8n logs one warning for each level and dropped key.
- Node metadata from the Tools Agent (`ai.agent.*`) uses the node prefix too.
- Set the same value on main, workers and webhook processes.

### The `otel.configure` external hook

An operator can change what n8n sends to the OTel backend with one
[external hook](https://docs.n8n.io/deploy/host-n8n/configure-n8n/external-hooks) file.
`OtelService` runs the hook once at startup, on main, worker and webhook processes, and gives
it an API with four functions. Each mapper gets the attributes of one span and returns a plain
object. n8n keeps only string values.

- `registerResourceAttributeMapper((spanAttributes) => attributes)`: the result is merged into
  the resource of each exported span. n8n's own resource attributes (`service.name`,
  `service.version`, `n8n.instance.*`) win over the hook.
- `registerOutboundBaggageMapper((spanAttributes) => entries)`: the result is sent as a
  `baggage` header next to `traceparent` on outbound requests. Without a mapper, n8n sends no
  `baggage` header.
- `dangerouslyOverrideResourceAttributes((spanAttributes) => attributes)`: the result wins over
  n8n's own resource attributes, for example `service.name`.
- `dangerouslyOverrideSpanAttributes((spanAttributes) => attributes)`: the result wins over the
  attributes of the exported span, for example `gen_ai.agent.id`.

The two `dangerously` functions go against the rule that n8n's own values win. n8n reports the
n8n instance as the OpenTelemetry resource, and the OpenTelemetry Collector is the correct place
to rename or regroup telemetry. Use these functions only when the operator cannot change the
collector. n8n does not check the result. The operator who writes the hook owns it.

- They change the export only. The mappers and the outbound baggage still get the span
  attributes that n8n set.
- n8n ignores a key that starts with `n8n.`, because that prefix is reserved.
- n8n logs one warning for each key that an override sets or that n8n ignores.
- A span override runs for each exported span, also agent spans. The mapper must return `{}`
  for the spans that it does not change.

A failing `otel.configure` callback at startup logs one warning, and n8n starts without the
mappers. A mapper that throws logs one warning, then n8n ignores it and keeps the span as it is.

Example hook file. Load it with `EXTERNAL_HOOK_FILES=/absolute/path/to/otel-project-resource.hook.js`:

```js
const projectIdFrom = (spanAttributes) => {
	const projectId = spanAttributes['n8n.project.id'];
	return typeof projectId === 'string' ? { 'project.id': projectId } : {};
};

module.exports = {
	otel: {
		configure: [
			async (api) => {
				api.registerResourceAttributeMapper(projectIdFrom);
				api.registerOutboundBaggageMapper(projectIdFrom);
				api.dangerouslyOverrideResourceAttributes((spanAttributes) => {
					const team = spanAttributes['n8n.project.custom.team'];
					return typeof team === 'string' ? { 'service.name': `n8n-${team}` } : {};
				});
			},
		],
	},
};
```

### Module architecture
```mermaid
graph TD
    subgraph Module Layer
        MOD["OtelModule
        @BackendModule on main, worker and webhook"]
    end

    subgraph Configuration
        CFG["OtelConfig
        env vars to typed config"]
        SET["OtelSettingsService
        DB row merged with config, env vars win"]
        CTRL["OtelSettingsController
        main only: GET and PUT settings, POST test trace"]
    end

    subgraph SDK Layer
        SVC["OtelService
        builds the export parts"]
        SDK["OtelSdk (startup step)
        NodeSDK, tracer gate, swappable parts"]
        API["Global @opentelemetry/api
        registered once at startup"]
    end

    subgraph Instrumentation Layer
        LCH["OtelLifecycleHandler
        @OnLifecycleEvent and @OnPubSubEvent"]
        ELT["ExecutionLevelTracer
        span maps by execution id, saves the trace context"]
        TCS["TraceContextService
        trace context and identity on the execution row"]
    end

    subgraph n8n Core
        LC(("Lifecycle events
        workflowExecuteBefore, Resume, After
        nodeExecuteBefore, After"))
        PUB(("Pub/Sub
        reload-otel-config"))
        REQ["Request helpers
        httpRequest, request, *WithAuthentication"]
        MCP["Nodes with their own transport
        MCP client nodes, helpers.getTraceHeaders()"]
        AGT["AgentRunTracingService
        AgentWorkflowExecutionService"]
    end

    COL[("OTLP collector")]

    MOD -- "1. load settings" --> SET
    SET --> CFG
    MOD -- "2. apply saved settings" --> SVC
    SVC -- "apply()" --> SDK
    SDK -- "registers at startup" --> API
    MOD -- "3. import handler" --> LCH
    MOD -- "4. main only" --> CTRL
    CTRL -- "applyAfterSave()" --> SVC
    SVC -- "publish" --> PUB
    PUB -. "fires" .-> LCH
    LCH -- "reloadSettings()" --> SVC

    LC -. "fires" .-> LCH
    LCH -- "start and end workflow and node spans" --> ELT
    LCH -- "persist and read" --> TCS
    ELT -- "trace.getTracer()" --> API
    REQ -- "outbound traceparent" --> ELT
    MCP -- "outbound traceparent" --> ELT
    AGT -- "getActiveContext()" --> ELT
    AGT -- "trace.getTracer()" --> API
    SDK -. "exports spans" .-> COL

    classDef module fill:#4a9eff,color:#fff
    classDef config fill:#f5a623,color:#fff
    classDef sdk fill:#7b68ee,color:#fff
    classDef inst fill:#50c878,color:#fff
    classDef core fill:#888,color:#fff

    class MOD module
    class CFG,SET,CTRL config
    class SVC,SDK,API sdk
    class LCH,ELT,TCS inst
    class LC,PUB,REQ,MCP,AGT,COL core
```

#### Manual validation
1. Create docker-compose files and start them `docker-compose up -d`
	 `docker-compose.yml`
```yaml
services:
  jaeger:
    image: jaegertracing/jaeger:latest
    ports:
      - "16686:16686" # UI
      - "4317:4317"   # OTLP gRPC
      - "4318:4318"   # OTLP HTTP
    command: ["--config", "/etc/jaeger/config.yaml"]
    volumes:
      - ./jaeger-config.yaml:/etc/jaeger/config.yaml:ro
```

`jaeger-config.yaml`
```yaml
service:
  extensions: [jaeger_storage, jaeger_query]
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [jaeger_storage_exporter]

extensions:
  jaeger_storage:
    backends:
      memory:
        memory:
          max_traces: 1000
  jaeger_query:
    storage:
      traces: memory
    ui:
      config_file: ""

receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

exporters:
  jaeger_storage_exporter:
    trace_storage: memory
```

Start n8n & point it at the jaeger instance
```
cd packages/cli
N8N_OTEL_ENABLED=true N8N_OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 pnpm run dev
```

### Wire protocol (OTLP/HTTP vs OTLP/gRPC)

`N8N_OTEL_EXPORTER_OTLP_PROTOCOL` selects how spans are delivered. It mirrors the
upstream `OTEL_EXPORTER_OTLP_PROTOCOL` spec and accepts:

| Value                     | Exporter                                   | Conventional port |
| ------------------------- | ------------------------------------------ | ----------------- |
| `http/protobuf` (default) | `@opentelemetry/exporter-trace-otlp-proto` | 4318              |
| `grpc`                    | `@opentelemetry/exporter-trace-otlp-grpc`  | 4317              |

```
cd packages/cli
N8N_OTEL_ENABLED=true \
  N8N_OTEL_EXPORTER_OTLP_PROTOCOL=grpc \
  N8N_OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4317 \
  pnpm run dev
```

Notes:

- Pick `grpc` only when the collector requires it (or for high span volume through
  infrastructure that passes HTTP/2 through cleanly). `http/protobuf` traverses
  proxies and firewalls more reliably and is easier to debug.
- The endpoint scheme controls TLS for **both** protocols: `https://` uses TLS,
  `http://` does not. There is no `grpc://` scheme.
- Because the scheme is load-bearing, `N8N_OTEL_EXPORTER_OTLP_ENDPOINT` must be an
  `http://` or `https://` URL. n8n logs a warning and uses the default endpoint if
  the value has another scheme or no scheme, e.g. `localhost:4318`. The scheme is
  matched case-insensitively, and n8n lowercases it before it reaches the exporter.
- gRPC endpoints take **no URL path**, so `N8N_OTEL_EXPORTER_OTLP_TRACING_PATH` is
  ignored when the protocol is `grpc`.
- `N8N_OTEL_EXPORTER_OTLP_HEADERS` entries are sent as gRPC metadata. Keys are
  lowercased (gRPC metadata keys are lowercase ASCII); an entry grpc-js rejects is
  skipped with a warning instead of failing startup.
- The startup connectivity check waits for a grpc-js channel to become ready for
  `grpc` (an HTTP `HEAD` request is meaningless against an HTTP/2-only server).
  The channel dials the host and port of the endpoint, so readiness proves TCP,
  the TLS handshake for `https://`, and an HTTP/2 connection. It is not proof that
  OTLP/gRPC is served there — use "Send test trace" in Settings → OpenTelemetry
  for the real check.
- An endpoint without a port dials the grpc-js default port 443, not 4317. Always
  give the port, e.g. `http://127.0.0.1:4317`.
- The check uses the default TLS trust store. It does not use the certificate
  material that the exporter reads from `OTEL_EXPORTER_OTLP_CERTIFICATE`,
  `OTEL_EXPORTER_OTLP_CLIENT_KEY` and `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE`, so a
  collector behind a private CA, or one that needs mTLS, can fail the check and
  still receive spans.
- n8n has no setting for a custom CA or mTLS. Use the upstream
  `OTEL_EXPORTER_OTLP_*` certificate variables above, or `NODE_EXTRA_CA_CERTS`.
