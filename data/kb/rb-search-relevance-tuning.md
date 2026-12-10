---
id: rb-search-relevance-tuning
title: Search - relevance tuning
kind: runbook
service: search-api
updated: 2026-05-12
owner: search
---

## Purpose

Use this runbook when merchandisers report that search results rank poorly, for example an obvious best seller appears on page three. It is about result quality, not availability.

## Checks

1. Reproduce the query and note the scores returned for the top ten products.
2. Check whether the product title or category was changed recently.
3. Compare results with the `semantic_rerank` flag on and off in a test environment.

## Adjusting weights

Boost weights live in the search-api configuration repository. Raise the title boost in steps of 0.2 and re-run the query set. Do not change weights in production without a ticket and review by the search team.

## Verification

The agreed query set should rank the expected product in the top five. Record the change in the search team's tuning log.
