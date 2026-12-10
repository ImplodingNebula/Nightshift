---
id: rb-cardbridge-degraded
title: Cardbridge provider degraded or down
kind: runbook
service: cardbridge
updated: 2026-09-30
owner: payments
---

## Symptoms

Card payments fail or hang. payments-api logs "cardbridge POST /authorise failed status=504" and its error rate is high while `db_pool_in_use` stays normal (25 to 45). checkout-api reports "payment step failed". Cardbridge logs show a status of degraded with an incident number.

## Checks

1. Read the Cardbridge status lines in the logs. If it says degraded or down, the cause is external.
2. Confirm payments-api `db_pool_in_use` is normal. If it is pinned at 100 use `rb-payments-pool` instead.
3. Check that no payments-api or checkout-api release shipped recently.

## Remediation

We cannot fix Cardbridge. Restarting, rolling back or scaling payments-api does not help and adds load on a provider that is already struggling. Do not do it.

Keep orders flowing by setting the flag `payment_fallback_queue` to true on checkout-api. Orders are accepted and card capture is queued until the provider recovers.

Post a customer-facing status update with the on-call human's approval, following `pol-status-updates`.

## Verification

The checkout-api error rate falls under 1 percent after the flag change even though Cardbridge is still degraded. When Cardbridge reports operational, drain the capture queue and set the flag back to false.
