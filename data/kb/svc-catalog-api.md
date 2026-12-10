---
id: svc-catalog-api
title: Catalog API - service notes
kind: service
service: catalog-api
updated: 2026-08-26
owner: catalog
---

## What it does

catalog-api serves product details, prices and availability to the storefront. It caches built pages in session-cache and queries search-index for filters.

## Normal ranges

Error rate under 0.5 percent, p95 latency about 140 ms, about 430 requests per second, `cache_hit_rate` about 94 percent, five replicas.

## Config

`cache_ttl_s` sets how long a built page stays in session-cache. The normal value is 300. Values above 900 are not allowed by team policy, because a longer lifetime fills session-cache with stale pages and evicts sessions. Release 4.20.0 raised it to 86400 by mistake.

## Known failure modes

- Cache hit rate collapse after a TTL change or a cold cache. See `pm-2026-08-cache-stampede`.
- Slow pages when search-index is busy. The nightly reindex is normal and does not affect catalog pages.

## Safe and unsafe actions

Changing `cache_ttl_s` is a safe config change. Rolling back catalog-api does not clear entries already written with the long lifetime.
