# Workflow build efficiency benchmark

This benchmark measures how many model tokens an agent uses to build one workflow.
It is deterministic: the same tree always gives the same numbers.
It makes no model calls.

Use it to compare the SDK syntax, the node type definitions, the search results and the instructions of two versions.

## Run

Build the node packages first. The benchmark reads their generated node definitions.

```bash
pnpm turbo build --filter=n8n-nodes-base --filter=@n8n/n8n-nodes-langchain
cd packages/@n8n/workflow-sdk
pnpm bench:efficiency capture --arm legacy
pnpm bench:efficiency capture --arm compact
pnpm bench:efficiency compare legacy compact
```

## What it measures

The corpus is 100 published templates with 3 to 20 nodes (`corpus.json`).
Each template is reduced to what an agent writes for a new workflow: no sticky notes, no positions, no node ids.

For each template, the benchmark scripts the model calls that an agent makes when it follows the instructions of a surface with no mistakes.
It counts the tokens that the model reads and writes in each call, with the `o200k_base` tokenizer.

| Surface | Scripted calls |
|---|---|
| Instance MCP server | SDK reference, best practices, node search, node types, create. The `legacy` arm adds the node config check and the separate validate call that its instructions require. |
| Instance AI | Load the workflow-builder skill, node search, node types, write the file, build. The first build that passes adds the post-build flow. |

Each call reads the whole conversation so far.
The cost of a session is in input-token units: cache write 1.25, cache read 0.1, output 5.

| Arm | Syntax | Text, definitions, search results |
|---|---|---|
| `legacy` | Object form `node({ type, version, config })` | Frozen token counts of commit `d42c701731e` (`baseline-artifacts.json`) |
| `compact` | Compact form `node(type, name, parameters, options)` | The current tree |

## Results

Means for one workflow.

| Metric | legacy | compact | Change |
|---|---:|---:|---:|
| MCP SDK reference (tokens) | 13976 | 3915 | -72.0% |
| Instance AI skill (tokens) | 11992 | 10401 | -13.3% |
| Instance AI post-build flow (tokens) | 7449 | 6195 | -16.8% |
| Code for one workflow (tokens) | 1596 | 1271 | -20.4% |
| Node type definitions for one workflow (tokens) | 8566 | 5768 | -32.7% |
| Search results for one workflow (tokens) | 3618 | 1489 | -58.8% |
| MCP: model calls | 8 | 6 | -25.0% |
| MCP: output tokens | 4793 | 1541 | -67.8% |
| MCP: cost, no cache | 205212 | 59633 | -70.9% |
| MCP: cost, with cache | 81207 | 30757 | -62.1% |
| Instance AI: output tokens | 1906 | 1581 | -17.1% |
| Instance AI: cost, no cache | 123706 | 95310 | -23.0% |
| Instance AI: cost, with cache | 60514 | 46899 | -22.5% |

## Limits

- The script has no failed builds and no retries. A real agent makes mistakes, and each retry on the MCP surface writes the code again.
- The Instance AI system prompt and tool list, and the system prompt of an MCP client, are not counted. They do not come from the SDK and are the same in both arms.
- The search queries are one query for each node type of the template.
- The node ids in the benchmark search results have no package prefix, in both arms.
- Tokens of another tokenizer differ, but the ratios stay close.

## Real-model check

`real-check.ts` asks a model, through the `claude` CLI, to write six workflows from the SDK guide and the node type definitions.
It parses and validates each answer.
It is not deterministic and it uses model tokens.

```bash
pnpm exec tsx benchmarks/efficiency/real-check.ts --model sonnet
```
