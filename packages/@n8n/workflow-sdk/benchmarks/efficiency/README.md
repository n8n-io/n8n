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
| Instance AI | Load the workflow-builder skill, node search, node types, write the file, build, load the post-build flow. The file has the SDK import line in both arms. |

Each call reads the whole conversation so far.
The cost of a session is in input-token units: cache write 1.25, cache read 0.1, output 5.

| Arm | Syntax | Text, definitions, search results |
|---|---|---|
| `legacy` | Object form `node({ type, version, config })` | Frozen token counts of `master` at commit `550a8a623dd` (`baseline-artifacts.json`) |
| `compact` | Compact form `node(type, name, parameters, options)` | The current tree |

To freeze a new baseline, copy this folder into a built checkout of the baseline commit.
Then run `tsx benchmarks/efficiency/run.ts freeze --commit <sha>` there and copy `baseline-artifacts.json` back.

## Results

Means for one workflow.

| Metric | legacy | compact | Change |
|---|---:|---:|---:|
| MCP SDK reference (tokens) | 14299 | 4096 | -71.4% |
| Instance AI skill (tokens) | 3813 | 3944 | +3.4% |
| Instance AI post-build flow (tokens) | 1947 | 1947 | 0.0% |
| Code for one workflow (tokens) | 1596 | 1271 | -20.4% |
| Node type definitions for one workflow (tokens) | 8365 | 5680 | -32.1% |
| Search results for one workflow (tokens) | 3640 | 1475 | -59.5% |
| MCP: model calls | 8 | 6 | -25.0% |
| MCP: output tokens | 4793 | 1541 | -67.8% |
| MCP: cost, no cache | 207580 | 60921 | -70.7% |
| MCP: cost, with cache | 81725 | 31093 | -62.0% |
| Instance AI: output tokens | 1936 | 1637 | -15.4% |
| Instance AI: cost, no cache | 95561 | 72391 | -24.2% |
| Instance AI: cost, with cache | 41927 | 32493 | -22.5% |

## Limits

- The script has no failed builds and no retries. A real agent makes mistakes, and each retry on the MCP surface writes the code again.
- The Instance AI system prompt, tool list and context cues, and the system prompt of an MCP client, are not counted. They do not come from the SDK and are the same in both arms.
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
