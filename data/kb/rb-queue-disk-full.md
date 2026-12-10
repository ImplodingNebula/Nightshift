---
id: rb-queue-disk-full
title: Event queue - broker disk full
kind: runbook
service: event-queue
updated: 2026-04-02
owner: data-platform
---

## Symptoms

Producers log "No space left on device". inventory-api reservations time out, checkout partly fails and notify-worker `queue_lag` grows, so order emails arrive late. The event-queue `disk_used` metric is above 95 against a normal 47. The metrics store also writes through the queue, so dashboards may go blank.

## Checks

1. Read the event-queue logs for "log dir ... used" warnings and see which topic holds the most bytes.
2. Check the deploy history for a release that added a topic or raised write volume, for example a debug or audit topic.
3. Check `retention_h` on event-queue. Normal is 72 hours.
4. If metrics are unavailable, rely on logs, deploys and the topology page. Do not guess numbers.

## Remediation

Shorten retention: set `retention_h` on event-queue to 24 or less. The broker deletes expired segments and frees disk within minutes. Then ask the owning team to disable the topic that caused the growth.

Do not restart the broker while the disk is full. Recovery needs free space, so the restart makes the outage longer and disconnects every consumer.

Rolling back the release that added the topic stops the growth but frees nothing.

## Verification

`disk_used` falls below 70, producers stop erroring, and notify-worker `queue_lag` returns towards its normal 120 within about fifteen minutes. Restore `retention_h` to 72 only after the topic is fixed.
