# Gate fixes + A3 + A4, editor-port 3eb5044

## Cap fix (the list now says what the server enforces)
`capClass(t)` in core/mcp.mjs returns render | write | total. callTool uses it for consume(); toolRegistry exposes it as `cap`. The old `countsTowardCap` boolean is gone: it said write tools did not count and output tools did, the opposite of consume().
Settings line per tool: "counts toward the daily render cap (N)" / "counts toward the daily write cap (N)" / "read: only the overall daily limit (N)". N comes from the server's `caps` in the same response; the section says caps apply in open mode only.
Test (tests/cap-class.test.mjs): three tools per class, called in open mode with a large cap, move exactly the counter the registry named (every call also moves the overall counter); a zero write cap refuses write tools, a zero render cap refuses render tools, and projects_list still runs and moves only the overall counter.

## Cloud ruling (option b)
/api/state on the local server carries `mcp: true`; cloud/src/index.mjs /api/health carries `mcp: false`. In cloud mode Settings shows a plain "not available on this host yet" line, no error, no retry, and never calls the endpoint. The tools list is local-server only until the Worker gets MCP.

## A3 sign out
"..." menu in the app top bar: 44px button, 44px items, Esc closes, outside click closes, holds a link to the tool list and a sign-out item. Settings has its own sign-out button. Both hidden in open mode (from /api/session). Sign out posts /api/logout then goes to the login page.
Test: logout answers 200, clears the cookie with Max-Age=0, the next /api/state with the cookie the browser now holds is 401, /api/session says signedIn false. Browser: menu item present at 390, >=44px, inside the viewport; Settings button present; signing out lands on /login.html and the next fetch is 401; open mode shows neither button.

## A4 dead session
Any 401 on the local server (app shell via api(), canvas page via a fetch wrapper) shows one toast then the login page. In cloud mode a 401 is a wrong deployment password, not an expired session, so nothing happens.
Test: the server is restarted with a different SESSION_SECRET while a tab is open; the tab shows the toast and lands on /login.html.

## Mobile pill (second attempt, with the measurement)
First attempt reserved the pill band in the content box; that only helped when the chain already fitted. Six nodes at 390 measured: node 2 at 543..753 against a pill at 716..760, still overlapping.
Now mobile fit() fits the height too (zoom = min(width fit, height fit), floor .35): nodes 288..678, pill 716..760, strip below. Screenshot canvas-390-pill-nodes.png.
Tradeoff: with six or more nodes on a 390 phone, "fit" shows the chain small; tapping a node still pans to it and opens the inspector.

## Tests
54 pass on the working tree and on a fresh clone (git archive HEAD into an empty dir, chrome cache moved aside, npm ci && npm test).

## Not proven
- The 401 toast/redirect was exercised by restarting the server with a new secret, not by a real 7-day cookie expiring.
- No real phone; numbers are headless Chrome at 390.
- The cloud capability flag is served by the Worker code but the Worker was not deployed or run in this commit.

## Open question I could not answer
The gate note said tests/mcp-tools.test.mjs shows 33 names against 32 in the list. Counted in this tree: toolRegistry() 32, toolCatalog() 32, META 32, no duplicate names, and the test compares the two name arrays element by element, so a 33rd name would fail it. If the 33 came from a count in the reviewer's own reading, the tree is consistent; if they saw a real extra name, the file to look at is the test output line, which I could not reproduce.
