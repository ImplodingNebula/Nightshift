---
id: rb-cache-memory
title: Session cache - memory full and evictions
kind: runbook
service: session-cache
updated: 2025-03-11
owner: data-platform
---

## Symptoms

Memory on session-cache sits close to 99 percent and `evictions_per_s` is in the thousands instead of the usual single digits. `cache_hit_rate` falls from 96 percent. Sessions are lost, so sign-in fails intermittently, and pages that depend on cached data slow down.

## Checks

1. Confirm `memory` on session-cache is above 95 and `evictions_per_s` is far above 2.
2. Check the `maxmemory_policy`. It should be `allkeys-lru`, which evicts the least recently used keys when memory is full.
3. Look for a recent release that changed cache lifetimes or added a large key family.

## Remediation

Restart the session-cache node. A restart frees all memory at once and the cache refills from normal traffic. Restart one node at a time during a quiet period and expect sessions held on that node to be lost.

If memory fills again within the hour, raise the node size and ask the owning team to review key lifetimes.

## Verification

After the restart, `memory` should be below 70 percent, `evictions_per_s` below 10 and `cache_hit_rate` climbing back towards 96 percent over about thirty minutes.
