---
id: rb-payments-pool
title: Payments API - database connection pool exhaustion
kind: runbook
service: payments-api
updated: 2026-09-18
owner: payments
---

## Symptoms

Card authorisations fail with HTTP 503 and checkout reports "payment step failed". In the payments-api
logs the signature is `PoolTimeoutError: could not acquire a database connection`. The `db_pool_in_use`
metric sits at 100 while CPU stays low, because requests are waiting, not working.

## Checks

1. Confirm `db_pool_in_use` on payments-api is pinned at 100.
2. Compare `db_pool_size` in the running config with the expected value of 40.
3. Check the deploy history for a payments-api release in the last hour. A config-only release can
   change the pool size without any code change.
4. Check orders-db `connections`. If the database is far below `max_connections` (400) the database is
   not the bottleneck; the pool is.

## Remediation

- Preferred: roll back payments-api to the previous release if the pool size changed in the latest one.
- Alternative when a rollback is not allowed: set `db_pool_size` back to 40 with a config change.
- Do not scale payments-api out. Every new pod gets the same small pool, so the error rate stays the same.
- A restart empties the pool and looks like a fix for a few minutes. The pool fills again under load.
  Do not treat a restart as the resolution.

## Verification

`db_pool_in_use` falls below 60 and the payments-api error rate returns under 1 percent within five
minutes. Checkout recovers shortly after.
