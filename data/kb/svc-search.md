---
id: svc-search
title: Search - service notes (search-api and search-index)
kind: service
service: search-api
updated: 2026-10-21
owner: search
---

## What it does

search-api answers free-text queries and filters using search-index, an OpenSearch cluster. Both are owned by the search team. Search is not on the customer sign-in or checkout path.

## Nightly reindex

Every night from 01:30 to 03:00 the product index is rebuilt. During this window search-index CPU rises to about 90 percent and search-api p95 latency rises from 210 ms to about 320 ms. This is normal and documented. Do not pause or restart the job unless the search team asks; it must finish for tomorrow's results to be fresh.

## Normal ranges

search-api error rate under 0.5 percent, p95 latency about 210 ms (up to about 330 ms during the reindex). search-index CPU about 47 percent outside the reindex.

## What search cannot cause

A slow search does not produce 401 or 502 errors on sign-in or checkout. If those are failing, look at auth-api and edge-gateway first. See `rb-internal-cert-expiry`.
