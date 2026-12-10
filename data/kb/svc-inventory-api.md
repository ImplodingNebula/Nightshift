---
id: svc-inventory-api
title: Inventory API - service notes
kind: service
service: inventory-api
updated: 2026-10-14
owner: fulfilment
---

## What it does

inventory-api holds stock levels and reservations. checkout-api calls it to reserve stock. It reads and writes orders-db and publishes stock events to event-queue.

## Normal ranges

Error rate under 0.5 percent, p95 latency about 160 ms, around 120 requests per second, three replicas. Reservation lifetime is `reservation_ttl_s` 600.

## Known failure modes

- Overload from a flood of reservation calls. This is almost always caused by a caller, not by inventory-api itself. Check checkout-api flags first; see `rb-checkout-bulk-reserve`.
- Timeouts when event-queue cannot accept writes. If logs mention "No space left on device", see `rb-queue-disk-full`.
- Slow reservations when orders-db connections are high.

## Safe and unsafe actions

Scaling inventory-api or restarting it gives a short pause in errors, but the load returns. Treat both as stop-gaps and find the caller. inventory-api itself has no schema migrations pending.
