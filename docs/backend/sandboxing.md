---
title: Sandboxing
last_reviewed: 2026-12-30
contact: despairblue
---

# Sandboxing

Users can write code in n8n in three places:

- Expressions
- Code nodes
- Custom tools of agents

n8n runs arbitrary code in these sandboxes:

- [V8 isolates](https://github.com/laverdet/isolated-vm) for expressions on the backend, and for custom tools of agents
- [QuickJS](https://bellard.org/quickjs/), for expressions in the frontend
- Task runners for Code nodes
- Remote sandboxes for code that the n8n Assistant writes

This page explains how each sandbox protects the n8n process from this code.

## Expressions

By default, the backend and the frontend evaluate simple expressions directly, without a sandbox. One example is the [greeting](workflow-execution.md#engine) that reads a name and adds it to a string.

For other expressions, the backend defaults to a [V8 isolate](https://github.com/laverdet/isolated-vm), a separate JavaScript heap with its own memory limit. The frontend defaults to [QuickJS](https://bellard.org/quickjs/). An expression can therefore give one result in the frontend and another on the backend.

## Code node

A Code node runs JavaScript or Python in a [task runner](https://github.com/n8n-io/task-runner-launcher). The task runner is a separate process next to the main in regular mode, or next to the worker in queue mode.

By default (`N8N_RUNNERS_MODE=internal`), the runner is a child process of n8n in the same container. It gets only a set of allowed environment variables, but it shares the files and the OS user of n8n. In `external` mode, the runner is in a sidecar container, so the code cannot reach the memory, environment variables, or files of n8n. In both modes, if the code crashes or goes over the heap limit of the runner, only the runner fails. In `internal` mode, the runner and n8n share the memory limit of the container. If the container runs out of memory, the system can stop n8n too.

## Custom tools

<!-- contact: bjorger -->

A **custom tool** is a function that a user writes for an agent to call. The `agents` module runs each custom tool in a pool of V8 isolates.

Unlike a task runner, an isolate runs inside the n8n process. If a custom tool runs out of memory, n8n discards its isolate, and the process keeps running.

## n8n Assistant

<!-- contact: Cadiac -->

The [n8n Assistant](ai-functionality.md#n8n-assistant) writes the source code of a workflow. It compiles the code in a remote sandbox, so its file writes and commands do not run on the n8n host. Without a sandbox, the Assistant cannot build workflows.

## Quiz

1. A user sees one value in the expression preview, and the backend gives another value. What is a likely cause?
   - A. The frontend uses QuickJS, and the backend uses a V8 isolate.
   - B. The frontend caches old run data.
   - C. The task runner changes the value.
   - D. The database rounds the value.
2. In queue mode, where does a Code node run for a production webhook call?
   - A. In a task runner next to the main.
   - B. In the isolate pool of the main.
   - C. In a task runner next to the worker.
   - D. Inside the worker process.
3. Where does a custom tool of an agent run?
   - A. In a task runner.
   - B. In an isolate of the `agents` module.
   - C. In the remote sandbox of the n8n Assistant.
   - D. In a separate container.

<details>
<summary>Answers</summary>

1. A. QuickJS and V8 can give different results for the same expression.
2. C. A runner sits next to the process that runs the workflow. For this webhook call, that process is a worker.
3. B. The `agents` module runs custom tools in a pool of V8 isolates, not in task runners.

</details>
