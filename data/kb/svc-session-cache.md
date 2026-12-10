---
id: svc-session-cache
title: Session cache - service notes
kind: service
service: session-cache
updated: 2026-09-05
owner: data-platform
---

## What it does

session-cache is Redis. It holds customer sessions, baskets and cached catalog pages. storefront-web, catalog-api, auth-api, search-api and checkout-api all read from it, so a problem here shows up in many places at once.

## Normal ranges

Memory about 58 percent, `cache_hit_rate` about 96 percent, `evictions_per_s` about 2, p95 latency 3 ms, three replicas. The `maxmemory_policy` is `allkeys-lru`.

## Known failure modes

- Memory pressure and mass eviction. Evictions drop sessions, so sign-in fails intermittently. See `rb-cache-memory` and `pm-2026-08-cache-stampede`.
- Cold start after a restart. Every lookup misses and the load moves to catalog-api and orders-db.

## Safe and unsafe actions

`purge_cache` with a narrow pattern, such as `catalog:page:*`, is the safe lever. A restart drops every session and is not safe during busy periods. All changes to this service need approval; see `pol-change-approval`.
