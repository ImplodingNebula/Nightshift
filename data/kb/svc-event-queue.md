---
id: svc-event-queue
title: Event queue - service notes
kind: service
service: event-queue
updated: 2026-04-04
owner: data-platform
---

## What it does

event-queue is a Kafka cluster that carries order and stock events. inventory-api and checkout-api publish to it, notify-worker consumes from it, and the metrics store also writes through it.

## Normal ranges

`disk_used` about 47 percent, `queue_lag` about 80, p95 latency 9 ms, error rate near zero, three brokers. Retention is `retention_h` 72 hours.

## Known failure modes

- Disk full. Producers fail with "No space left on device" and the metrics store goes blank because it writes through the queue. See `rb-queue-disk-full` and `pm-2026-03-queue-disk`.
- Consumer lag. notify-worker lag above a few thousand means emails are late.

## Safe and unsafe actions

Lowering `retention_h` is the safe way to free disk. Do not restart a broker whose disk is full. Any release that adds a topic should state its expected write volume in the deploy notes.
