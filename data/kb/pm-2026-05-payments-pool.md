---
id: pm-2026-05-payments-pool
title: Write-up - payments outage of 14 May 2026 (pool exhaustion)
kind: postmortem
service: payments-api
updated: 2026-05-16
owner: payments
---

## Summary

Card payments failed for 47 minutes. A load test profile had been left enabled and held database
connections open, so the payments-api connection pool ran out.

## Timeline

- 19:02 first `PoolTimeoutError` in payments-api.
- 19:10 on-call restarted payments-api. Errors stopped for about four minutes, then returned.
- 19:21 payments-api scaled from 4 to 8 pods. No improvement.
- 19:40 load test profile disabled. Pool use fell and errors stopped by 19:49.

## What we learned

- A restart hides this failure for a few minutes and costs time. It is not a fix.
- Scaling out does not help when each pod's pool is the limit.
- The fastest signal is `db_pool_in_use` pinned at 100 with low CPU.

## Follow-up

The runbook `rb-payments-pool` was rewritten after this incident.
