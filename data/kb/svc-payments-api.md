---
id: svc-payments-api
title: Payments API - service notes
kind: service
service: payments-api
updated: 2026-10-02
owner: payments
---

## What it does

payments-api authorises and captures card payments. checkout-api calls it once per order. It talks to
the external provider Cardbridge and writes each attempt to orders-db.

## Dependencies

- Cardbridge (external). We cannot change it; we can only read its status.
- orders-db, through a connection pool. The normal pool size is 40 per pod and normal use is 30 to 40
  percent of the pool.

## Normal ranges

Error rate under 0.5 percent, p95 latency around 380 ms, `db_pool_in_use` between 25 and 45.

## Known failure modes

- Pool exhaustion: see the runbook `rb-payments-pool`.
- Provider degradation: see the runbook `rb-cardbridge-degraded`.
- A slow orders-db shows up here as rising latency before errors.

## Safe and unsafe actions

Rolling back a config-only release is safe. Releases that carry a schema migration are marked in the
deploy notes and must not be rolled back without the data-platform team.
