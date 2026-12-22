---
name: mcp-app-starters
description: >-
  HTML starters for an MCP App on a custom MCP server: a table with filters and
  row actions, a form, a bar chart, and an approval. Load it before you write
  the first HTML of an app.
---

# MCP App starters

Copy the starter that fits, then change the tool names, fields, and text. Each
one uses the base styles, so it needs no colors of its own. All of them put
data in the page as text. Do not use `innerHTML` with data.

## Table with filters and row actions

The filter values come from the rows, so each button gives a result.

```html
<div class="stack">
  <h2>Support queue</h2>
  <div class="row" id="filters" aria-label="Filter by status"></div>
  <table>
    <thead><tr><th>Ticket</th><th>Status</th><th></th></tr></thead>
    <tbody id="rows"></tbody>
  </table>
  <p class="muted" id="message" role="status">Loading…</p>
</div>
<script>
  const $ = (id) => document.getElementById(id);
  let rows = [], filter = '', canChat = false;
  window.mcpApp.supports('message').then((yes) => { canChat = yes; draw(); });
  function button(text, onclick) {
    const el = document.createElement('button');
    el.textContent = text;
    el.onclick = onclick;
    return el;
  }
  function draw() {
    const values = ['', ...new Set(rows.map((row) => row.status))];
    $('filters').replaceChildren(...values.map((value) => {
      const el = button(value || 'All', () => { filter = value; draw(); });
      el.setAttribute('aria-pressed', String(value === filter));
      return el;
    }));
    const shown = rows.filter((row) => !filter || row.status === filter);
    $('rows').replaceChildren(...shown.map((row) => {
      const tr = document.createElement('tr');
      tr.insertCell().textContent = row.subject;
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = row.status;
      tr.insertCell().append(badge);
      const action = tr.insertCell();
      if (canChat) action.append(button('Summarize', () =>
        window.mcpApp.sendMessage(`Summarize ticket ${row.id}: ${row.subject}`)));
      return tr;
    }));
  }
  window.mcpApp.onResult((result) => {
    const data = result.structuredContent?.data;
    const ok = !result.isError && Array.isArray(data);
    rows = ok ? data : [];
    $('message').textContent = ok ? (rows.length ? '' : 'No tickets.') : 'Cannot load tickets.';
    draw();
  });
</script>
```

## Form that saves

Save on the click of a `type="button"` button. The sandbox blocks form
submission, so `onsubmit` never runs.

```html
<form class="stack" id="form">
  <h2>Log a visit</h2>
  <label>Customer <input name="customer" required></label>
  <label>Notes <textarea name="notes" rows="3"></textarea></label>
  <div class="row"><button type="button" class="primary" id="save">Save visit</button><span id="message" role="status"></span></div>
</form>
<script>
  const form = document.getElementById('form');
  const message = document.getElementById('message');
  const save = document.getElementById('save');
  save.onclick = async () => {
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form));
    save.disabled = true;
    message.textContent = 'Saving…';
    try {
      const result = await window.mcpApp.callTool('log_visit', values);
      message.textContent = result.isError ? 'Cannot save. Try again.' : 'Saved.';
      if (!result.isError) window.mcpApp.updateContext(`The user logged a visit to ${values.customer}.`);
    } catch {
      message.textContent = 'Cannot save. Try again.';
    } finally {
      save.disabled = false;
    }
  };
</script>
```

## Bar chart

```html
<div class="stack">
  <h2>Orders by region</h2>
  <div id="chart" class="stack"></div>
</div>
<script>
  window.mcpApp.onResult((result) => {
    const chart = document.getElementById('chart');
    const rows = result.structuredContent?.data;
    if (result.isError || !Array.isArray(rows)) { chart.textContent = 'Cannot load orders.'; return; }
    if (!rows.length) { chart.textContent = 'No orders.'; return; }
    const max = Math.max(1, ...rows.map((row) => Number(row.orders) || 0));
    chart.replaceChildren(...rows.map((row) => {
      const item = document.createElement('div');
      const label = document.createElement('div');
      label.textContent = `${row.region}: ${row.orders}`;
      const bar = document.createElement('div');
      bar.style.cssText = `height:10px;border-radius:5px;background:var(--app-info);width:${(Number(row.orders) || 0) / max * 100}%`;
      item.append(label, bar);
      return item;
    }));
  });
</script>
```

## Approval

A write needs a clear click. Show what changes before it, and the result after it.

```html
<div class="card stack">
  <h2 id="title">Loading…</h2>
  <p id="details"></p>
  <div class="row" id="actions" hidden>
    <button class="primary" data-decision="approved">Approve</button>
    <button class="danger" data-decision="rejected">Reject</button>
  </div>
  <p id="message" role="status"></p>
</div>
<script>
  const $ = (id) => document.getElementById(id);
  let request;
  window.mcpApp.onResult((result) => {
    request = result.isError ? undefined : result.structuredContent?.data?.[0];
    $('title').textContent = request ? request.title : 'No request to review';
    $('details').textContent = request ? `${request.requester} asks for ${request.amount}` : '';
    $('actions').hidden = !request;
  });
  for (const button of document.querySelectorAll('[data-decision]')) {
    button.onclick = async () => {
      const { decision } = button.dataset;
      const buttons = [...$('actions').children];
      buttons.forEach((el) => { el.disabled = true; });
      $('message').textContent = 'Saving…';
      try {
        const result = await window.mcpApp.callTool('decide_request', { id: request.id, decision });
        if (result.isError) throw new Error();
        $('actions').hidden = true;
        $('message').textContent = decision === 'approved' ? 'Approved.' : 'Rejected.';
        window.mcpApp.updateContext(`The user ${decision} request ${request.id}.`);
      } catch {
        $('message').textContent = 'Cannot save. Try again.';
      } finally {
        buttons.forEach((el) => { el.disabled = false; });
      }
    };
  }
</script>
```
