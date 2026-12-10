---
id: pm-2026-03-queue-disk
title: Write-up - event queue disk full on 9 March 2026
kind: postmortem
service: event-queue
updated: 2026-03-12
owner: data-platform
---

## Summary

An audit topic added by a release doubled write volume to event-queue. The broker disk reached 98 percent and producers failed with "No space left on device". Reservations timed out for 58 minutes and order emails were late by up to an hour.

## Timeline

- 08:20 release enabled the audit topic.
- 11:05 first disk warning at 91 percent, not acted on.
- 11:40 producers began failing; the metrics store went blank because it writes through the queue.
- 11:52 on-call restarted the broker. Log recovery stalled on the full disk and consumers dropped for eight minutes.
- 12:20 retention was reduced from 72 to 24 hours, freeing disk. Errors stopped by 12:38.

## What we learned

- A restart of a full broker made the incident longer.
- Shortening retention is the fast, safe lever.
- With the metrics store down, logs and deploy history were the only reliable evidence.

## Follow-up

A disk warning alert at 85 percent was added, and the runbook `rb-queue-disk-full` now says not to restart a full broker.
