---
id: svc-checkout-api
title: Checkout API - service notes
kind: service
service: checkout-api
updated: 2026-11-20
owner: checkout
---

## What it does

checkout-api turns a basket into an order. It reserves stock through inventory-api, takes payment through payments-api, checks the customer with auth-api and writes the order to orders-db. It also publishes order events to event-queue and reads baskets from session-cache.

## Normal ranges

Error rate under 0.5 percent, p95 latency about 420 ms, around 86 requests per second, five replicas.

## Flags and config

- `express_checkout` (true): one-page checkout.
- `bulk_reserve_v2`: reserves stock for a whole basket. Introduced in 7.4.0 and enabled at release. When it misbehaves it floods inventory-api; see `rb-checkout-bulk-reserve`.
- `payment_fallback_queue`: accepts orders and defers card capture. Used when the card provider is down; see `rb-cardbridge-degraded`.
- Config: `payment_timeout_ms` 6000, `retry_attempts` 2.

## Safe and unsafe actions

Flag changes take effect within a minute and are the preferred first move. Release 7.4.0 applied schema migration 0057 to orders-db, so a rollback to 7.3.2 is not possible without the data-platform team. See `pol-change-approval`.
