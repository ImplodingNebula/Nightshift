---
id: pm-2026-08-cache-stampede
title: Write-up - cache stampede of 19 August 2026 after a session-cache restart
kind: postmortem
service: session-cache
updated: 2026-08-24
owner: data-platform
---

## Summary

Session-cache memory filled after a catalog release lengthened page cache lifetimes. Following the runbook `rb-cache-memory`, on-call restarted session-cache. Every key was cold, so all page and session lookups missed at once and hit catalog-api and orders-db. The stampede lasted 40 minutes and was worse than the original fault.

## Timeline

- 10:12 session-cache memory at 99 percent, evictions above 4000 per second.
- 10:31 session-cache restarted as the runbook advises.
- 10:33 hit rate fell to 3 percent; catalog-api errors above 25 percent; orders-db connections near 360.
- 10:50 the key family `catalog:page:*` was purged and the TTL was reduced.
- 11:13 the system was back to normal.

## What we learned

The restart advice in `rb-cache-memory` is wrong for this failure. It drops every session and sends the full read load to the database with no warm keys. Do not restart the cache for memory pressure.

## Recommended response

Purge only the `catalog:page:*` keys with `purge_cache`, which frees most of the memory without touching sessions. Then set `cache_ttl_s` on catalog-api back to a short value, at most 900 seconds (normally 300).

## Follow-up

The runbook `rb-cache-memory` is due a rewrite and has not been updated yet. Until it is, treat this write-up as the current guidance.
