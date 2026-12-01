# 8a341a2: the three nits from the 0249213 gate

1. Banner border is now the warning yellow (`--lamp`). The earlier rule used `var(--warn)`, a token that does not exist, so the border fell back to the default.
2. Lamp label in the top bar: 12.25px and dim -> 1rem (14px) at the bone-2 colour.
3. Cloud banner names the host (`127.0.0.1:4396`) instead of the full URL; Settings still shows the full URL.
Also in this commit: setup report lists a `schema` item and warns "run the schema update" when the live database has no `runner_heartbeat` table (checked with sqlite_master, so it reflects the real database, not config).

Proof: `runner-offline-ui.test.mjs` now asserts the border colour equals the computed `--lamp`, the lamp label is >= 14px, and the banner contains the host but no `http://`. 62/62 local, 39/39 cloud. Screenshot attached.
Not proven: real Cloudflare, real phone.
