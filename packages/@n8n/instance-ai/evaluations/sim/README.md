# Sim mode (`--mocking sim`)

Sim mode runs each execution scenario against simulated services where a
simulation exists, and against the LLM mock for everything else. The AI Gym
(`@n8n/ai-gym`) fakes vendor APIs behind their real hostnames and keeps state.
It runs inside the eval instance, in the n8n process. The scenario runs on the
build instance, in the environment the workflow was built in.

Each request of the run has one of two answers:

- **The AI Gym**, for a host of a service the case has data for. It answers
  from the case's stored data.
- **The LLM mock**, for any other host: a company's own API, a vendor that is
  not simulated, a service whose data did not seed, an AI model. It answers
  as in LLM mode.

No vendor request of a run reaches a real service. One exception: a refresh of
an OAuth2 token is not guarded (see Limits). A scenario with no request for the
AI Gym runs in LLM mode.

The data of a case is written once from the case text and stored with the
case, in its `simSetup` field. It never follows the workflow: a workflow that names a channel or a spreadsheet that the
case does not give finds it missing, as it would for the real user. The harness
does not change the workflow.

The build meets the same accounts. Before the conversation, the CLI seeds one
tenant with the case's accounts and binds the build thread to it. A credential
that the user connects is a real account there, so the Assistant can look up
its channels and sheets. The simulated user knows its own accounts and fills a
setup card from them.

```mermaid
flowchart LR
    H[Eval CLI] -->|sim-admin: seed worlds, issue credentials, faults| N[Eval instance]
    H -->|thread-sim: bind the build thread to its tenant| N
    H -->|execute-with-llm-mock with sim: credentials, trigger items| N
    N -->|run's vendor requests, through the run's request guard| G[AI Gym, in the n8n process]
    H -->|sim-admin: events, final state| N
    H -->|evidence| J[Verifier]
```

## Run it

```bash
pnpm eval:instance-ai \
  --mocking sim \
  --sim-data .data/sim-data \
  --filter <case>
```

| Flag | Default | Description |
|------|---------|-------------|
| `--mocking` | `llm` | `llm` uses the LLM mock. `sim` uses the AI Gym |
| `--sim-data` | `<output-dir>/sim-data` | Directory for what a run had to write: the setup of a case that carries none, or of a scenario that the case's setup lacks |
| `--sim-examples` | — | Folder of `<service>.json` files (`{ example, events }`) for services whose example world the AI Gym does not serve yet |

## The deployment contract

Each eval instance (lane) needs the **`@n8n/ai-gym` package** where n8n
resolves its packages (`node_modules/@n8n/ai-gym` of the `n8n` package). n8n
does not depend on the package yet, so the deployment installs it. Without it,
sim runs fail with a framework error. The instance loads the package on the
first sim call. There is no gym server, no URL, no token and no certificate.

The CLI reaches the gym's admin API through the instance:
`POST /rest/instance-ai/eval/sim-admin` with `{ method, path, body }`. Each
instance runs its own gym, so the CLI seeds a run's tenant on the instance
that runs the scenario.

Only the node requests of a bound build thread and of an eval run go to the AI
Gym. The Assistant's model calls and other threads on the same instance do not
change. Every build and every scenario run uses its own tenant.

## What one build does

1. **Accounts.** The CLI reads the case's stored data, or writes it first (see
   "The stored data of a case"). It seeds one tenant with the accounts as
   they are when the user makes the request.
2. **Thread.** `POST /rest/instance-ai/eval/thread-sim` binds the build thread
   to the tenant and its services. The instance then answers the thread's
   node requests from the tenant: a lookup of a node's options, a credential
   test, a workflow run that the Assistant starts. A request to any other
   host goes out as usual.
3. **Credentials.** A credential that the case declares, or that the
   simulated user creates on a card, is an account on the tenant when the AI
   Gym issues its type. Its connection test and its lookups are real. The
   simulated user still connects no credential on its own.
4. **Setup cards.** The simulated user gets its account notes: the named
   things of its accounts with their ids. It answers a question or fills a
   setup field from them, and invents no resource. The notes are reference
   only: the script still decides what the user wants.
5. **Ids.** The build's tenant gives each record its own id. Before a
   scenario runs, the CLI replaces each such id in the workflow by the id the
   same record has in the scenario's tenant.

## What one scenario does

1. **Coverage.** The CLI reads the build instance's node descriptions and the
   AI Gym's manifests. For each node, it finds the service and the n8n
   credential type. There is no list of services in the harness. A node gets
   the LLM mock when no service has its host, when the AI Gym issues no
   credential that fits it, or when it calls an AI model. A host with no
   service of its own goes to the AI Gym's generic HTTP service when the
   user's messages or a scenario name the host: the case then says what the
   host answers, and the routes are written from it. A host that only a
   workflow names, built or seeded, stays with the LLM mock, because routes
   for it would be a guess at a real API or page. A Parallel task
   that names its own result fields also gets the LLM mock: no data written
   before the build has those fields. A service that the LLM mock answers
   for one node is left to the LLM mock for every node, because requests
   are routed by host.
2. **Data.** The CLI reads the scenario's stored data: the case's accounts,
   with the worlds this scenario replaces, its arrivals and its faults. On a
   simulated service that the workflow calls and the case has no data for,
   the user gets an empty account: the same person, no records. The service
   then checks the requests, and the verifier gets a note that the case
   names no data there. A service that takes no empty account gets the LLM
   mock.
3. **Seed and credentials.** The run gets one fresh tenant. Each service is
   seeded from its own world, and the AI Gym issues the credentials. A field
   that the build left for the user to fill (an empty resource locator, a
   placeholder) gets the only option of the user's account, when the node's
   own lookup returns exactly one: the user would pick it at setup. It is
   flagged `SETUP FIELD PICKED`. With no option or with more than one, the
   field stays as built and is flagged `SETUP FIELD LEFT EMPTY`.
4. **Ids.** An id that the build looked up in its own tenant is replaced by
   the id of the same record in this tenant. An id that the case names and
   its service does not keep is replaced the same way.
5. **Trigger.** A polling trigger that the AI Gym serves (Gmail Trigger)
   polls as a published workflow does. The instance
   polls it once (`POST /rest/instance-ai/eval/poll-with-sim/:id`), and the
   node records where it starts reading. Then the CLI sends the arrivals and
   the scenario's faults. The run polls again from that point, and the
   records that arrived start the run. For any other trigger, the CLI sends
   the arrivals first, and an LLM writes the trigger's output items from the
   scenario, with the services' ids where a field names a record they hold.
6. **Run.** The CLI calls the mock route,
   `POST /rest/instance-ai/eval/execute-with-llm-mock/:id`. The start node
   and the trigger items are fields of the request. The `sim` object holds
   the node parameters whose ids changed, the issued credentials, the AI
   Gym's host patterns, the run's tenant and, for a polling trigger, the
   first poll's state. The run is a mock run in every other way: a node that sends
   no HTTP request (a database node, an MCP node) gets the mock's answer in
   the same run. The instance:
   - stores the issued credentials in the workflow's project for the run
     only, so ids, OAuth2 refresh and permission checks work as in
     production;
   - prepares Data Tables, static data and Remove Duplicates history as in
     mock mode, and zeroes time-based waits;
   - sets the LLM mock on the run, as in LLM mode. Core asks it before
     credential auth. It answers a request unless the request goes to a
     service the AI Gym answers in this run; a node with no issued
     credential gets a mock credential, as in LLM mode;
   - sets a request guard on the run. Core asks the guard just before it
     sends a node request, after credential auth and signing. The guard
     sends the request with n8n's own HTTP client, so the query, the body
     and the answer are handled as for the real service. The run's tenant
     answers it in the n8n process, before a connection opens. The guard
     refuses any other host, so nothing reaches the network;
   - answers the model turns of AI chains and agents with the eval model,
     as in LLM mode.
7. **Evidence.** Node results come from the instance. Requests to the AI
   Gym come from its event log, matched to node runs by time. Requests
   the LLM mock answered come with the node results. The trace names the
   layer that answered each request, and the verifier is told that either
   layer can be wrong. It also gets the starting data and the final state of
   each simulated service.
8. **Cleanup.** The instance deletes the run's credentials. The CLI deletes
   the tenant, unless you pass `--keep-workflows`.

## How the results read

| Result | Meaning |
|--------|---------|
| Pass or `builder_issue` | As in LLM mode |
| `mock_issue` | The simulation or its starting data is wrong. A call that the AI Gym does not implement is a simulation gap |
| `framework_issue` | The harness failed (seeding, the run), or the run fails on a setup field left empty for which the case gives no value |
| `verification_gap` | The verifier could not decide from the artifact. The result is not a builder, simulation or harness failure |
| `TRIGGER FOUND NOTHING` | A polling trigger found no record, so the run stopped at the trigger. The verifier compares the trigger's filters with the starting data |
| Not covered | The run needed a host that the AI Gym does not serve. The scenario is incomplete and is not scored |

## The setup of a case (`simSetup`)

A case carries the setup of the simulated services in its `simSetup` field,
next to the scenarios. A scenario's `dataSetup` says in plain words what the
services hold. `simSetup` holds the same thing in the form the AI Gym loads.

Write it with one command, then store it with the case:

```bash
pnpm eval:sim-setup --base-url <eval instance> <case slug>   # writes simSetup into the case file
pnpm eval:langtracer-push --suite <suite> <case slug>        # stores the case, simSetup included
```

The command needs an eval instance with the AI Gym package (see "The deployment
contract"). It changes only the `simSetup` key of the case file. Run it again
after you change the request or a scenario: it keeps what still fits the case
text and writes the rest. `--rewrite` writes everything again. `--check` loads
each stored setup into the AI Gym and writes again only what the AI Gym
refuses: run it after an AI Gym upgrade, because a newer AI Gym can refuse
data that an older one took. Read the gaps it
prints. A gap is a part of the case that a simulated service cannot hold: fix
the case, or report the gap against the AI Gym.

A run reads `simSetup` and writes nothing. When a case has no `simSetup`, or
its text changed since the setup was written, the run writes the missing part
for that run only, keeps it in `--sim-data` and logs a warning. Such a case
meets other data on each run, so store its setup.

Three LLM steps write the setup, from the case only: the user's request, the
scenarios and, for a seeded case, the earlier conversation and the workflows
the user already has. None of them sees the workflow that the Assistant builds
or changes.

1. **Services.** The simulated services the user has an account on.
2. **Accounts.** One world document per service: the accounts when the user
   makes the request. It creates the containers the case names or implies,
   with the names and ids the case gives.
3. **Scenarios.** For each scenario: the worlds that differ from the accounts
   (each replaces the case's world of that service), the **arrivals** (records
   that come in during the scenario, as the AI Gym's simulated-user events)
   and the **faults** (`force_429`, `force_status`, `revoke_tokens`).

The writer of the accounts and the writer of a scenario check their own work
on the AI Gym. Each has a scratch tenant and these tools:

| Tool | What it does |
|---|---|
| `load_data` | Loads the world documents into a new scratch tenant. Returns the errors and the id of each record |
| `call_api` | Sends one request to the service's own API in the tenant, as a workflow would |
| `get_credential` | Gives the credential n8n would use, to send with `call_api` |
| `read_state` | Shows what a service holds |
| `do_action` | Scenario writer only. Makes a person other than the workflow act (an arrival) |
| `submit` | The answer. The CLI loads it into a fresh tenant and accepts it only when that works |

The writer reads its data back and corrects what does not match the case. What
a service cannot hold goes into `gaps`, one line each. The verifier gets the
gaps with the starting data, so it does not blame the workflow for them.

A date that the case gives relative to now is stored as a token and filled in
when the data is loaded: `{{date:+2d}}` (`YYYY-MM-DD`), `{{datetime:-3h}}` (ISO)
or with a format from `YYYY`, `MM`, `DD`, `HH` and `mm`: `{{date:+2d|DD/MM}}`.
`week` counts from the Monday of this week: `{{date:week-6d}}` is the Tuesday of
last week. A date is the date where the workflow runs: in the time zone that the
workflow sets, else in the time zone of the instance.

Every build of the case, every iteration and every model gets the same data.
The setup holds a digest of the request and the seeded history, and one of
each scenario's text. That is how the CLI knows that a part no longer fits the
case. A person can correct the setup by hand: the digests cover the case text,
not the setup.

## Limits

- A node whose URL is computed at run time is not matched to a service before
  the run. When no other node calls a simulated service, the scenario runs in
  LLM mode.
- Routing is by host. A vendor node of a service that is not in the run
  goes to the LLM mock by its name. An HTTP Request node to a host that two
  services share (Google Drive and Gmail) goes to the AI Gym when one of
  them is in the run.
- The build does not get the empty accounts: they exist only in the tenant
  of a scenario.
- A writing session that ends with no accepted answer stops the scenario.
- The LLM mock does not see the AI Gym's data, except the starting data
  it gets as context. An answer of one layer can contradict the other.
- A scenario runs in LLM mode when it has a send-and-wait node, or a polling
  trigger whose service has no data.
- A Wait node that resumes on a webhook or a form waits for an event the run
  does not send.
- The eval model answers model calls with a plausible reply, not with the
  real model's reply. A chain or agent whose model sub-node is not an OpenAI
  one calls its provider directly, which this run does not intercept.
- A refresh of an OAuth2 token is not guarded: it goes to the real token
  endpoint and fails.
- A redirect from a simulated service is answered to the node as it is, and
  is not followed.
- A polling trigger needs an event that brings its records (Gmail
  `deliver_message`). The AI Gym has no such event for Google Sheets
  yet, so the second poll of a Sheets trigger finds nothing.
- A container that the case does not name gets a name from the writer. The
  build learns it from a lookup or from the user, as in production. A build
  that guesses it fails.
- A replay case gets no accounts during its build: its request comes from the
  trace, after the build starts.
- Standalone n8n Agents (the agents suite) still run on the LLM mock.
