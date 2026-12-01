# A1 + A2, editor-port 07d65ae

## What is in it
A1, the endpoint and the registry:
- core/mcp.mjs: every registry tool carries `touches` (one of projects, nodes, wires, params, settings, assets, runs, video) and a one-line `effect`. New `toolRegistry()` returns name, title, description, kind, destructive, scope (KIND_SCOPE), touches, effect, countsTowardCap, inputs (from inputSchema: name, type, required, description). `toolCatalog()` unchanged, so MCP tools/list does not change.
- editor/server.mjs: `GET /api/mcp/tools` -> {ok, tools, counters:{total,read,write,run,destructive}, caps: OPEN_CAPS}. It sits in the same `routes` table as every other /api route, so the session gate covers it.

A2, the Settings list:
- Settings gets "أدوات الوكيل (MCP)". Every card is built from that response: search, filter chips (all/read/write/run/delete), groups by `touches`, one card per tool on --panel-2 at 14px radius with a 32px icon chip, 14px/700 title, LTR mono tool name, one-line description, kind chip. Delete tools use --bad on --panel-2.
- Tap opens: effect, scope, inputs with type and required, and whether the tool counts toward the daily cap in open mode (cap number from `caps` in the same response). Footer counters from the same response. Failure shows the message and a retry button.
- Arabic titles: TOOL_AR keyed by tool name, falls back to the registry title. Descriptions and effects are the registry's English strings.
- The MCP sheet has a "32 أداة" row that links to the list; the number comes from the same endpoint (it shows "—" if the call fails).

Two notes from the Lumora gate:
- Mobile pill: the mobile content box now reserves the pill band (52px) and fit() centres inside it with a floor, so the "01 /05" pill no longer sits on the second row of node footers. Measured: pill occupies y 716..760 at 844 height; content box ends above it.
- No new top-bar items: the sheet close X and the tool-list link are inside the sheets.

Also here because the same files changed: close X on both sheets (inline-end, 44px), mode tabs 44px tall with 12px text at every width (this is the `.seg button` leftover from the earlier gate, now covered by tests/topbar.test.mjs which measures every #top button), three new contrast pairs.

## What the tests prove
- tests/mcp-tools.test.mjs: every registry tool has title, description, kind in read/write/render/output, touches in the allowed set, an effect line longer than 5 chars and a scope in read/write/run/output; registry names equal catalog names; the endpoint answers 401 with no session and returns exactly the registry names once signed in.
- tests/tools-ui.test.mjs (real browser, 390 and 360): the page renders exactly the server's tool names (compared to toolRegistry() in the test), the page does not scroll sideways, every card is inside the viewport, every tool row and filter chip and the search field are >= 44px tall, the heading and footer counters match the response, tapping a card shows that tool's effect, scope and cap line, search narrows the list, and the delete chip shows exactly the destructive tools.
- Fresh clone (git archive HEAD into an empty dir, chrome cache moved aside, npm ci && npm test): 49/49 pass.
- scripts/contrast.mjs new pairs: bad on panel-2 5.93:1 (>=4.5), steel on panel-2 4.77:1 (>=3), tab on char 8.03:1 (>=3).

## Not proven, or deliberately not done
- The cloud/ Workers server does not get this endpoint in this commit: cloud/src/index.mjs has no MCP surface at all (no /mcp route, no tool registry), so there is nothing there to extend. Serving a tool list from the Worker that the Worker cannot run would be a false claim. Decision needed from you: (a) generate a JSON snapshot of the registry at commit time and serve it from the Worker, marked as the cloud's own list only once the Worker has MCP; or (b) leave the cloud out until the Worker gets MCP. The Settings section shows its error+retry state in cloud mode, which is honest.
- Descriptions and effect lines stay English in the Arabic UI (only titles are translated, as specified). If you want AR descriptions too, that is a registry change, not a UI one.
- Not checked on a real phone; the numbers above are headless Chrome at 390/360.
- Sound is untouched in this commit.

## Decisions I made alone
- Sheet close X glyph is "×" in a 44px round button, inline-end, same button class on both sheets.
- The tool-list link sits directly under the MCP sheet header, full width, 44px, so it is not a top-bar item.
- Filter chip "delete" means `destructive`, and "write" excludes destructive tools (so every tool appears under exactly one chip).
- The pill fix reserves 52px inside the existing mobile content box rather than adding padding to the node layer, because node positions come from layout()/fit(), not from CSS flow.
