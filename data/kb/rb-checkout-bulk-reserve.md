---
id: rb-checkout-bulk-reserve
title: Checkout - overload of inventory-api from bulk reservations
kind: runbook
service: checkout-api
updated: 2026-11-20
owner: checkout
---

## Symptoms

Checkout is slow, then fails with "reserve stock failed: inventory-api returned 503". inventory-api shows a request rate far above its usual 120 requests per second, a deep request queue and high CPU. orders-db connections climb well above the normal 180. Browsing is unaffected because only the order step calls inventory-api.

## Checks

1. Look at the checkout-api flags. If `bulk_reserve_v2` is true, the new reservation path is in use.
2. Read the checkout-api logs for "bulk reservation: N inventory-api calls issued for one basket". That line means the basket is not being batched.
3. Compare the inventory-api request rate with the usual 120. A ten-fold rise points here rather than at a database fault.
4. Check the deploy history of checkout-api for release 7.4.0 and read its notes for a schema migration.

## Remediation

Set the flag `bulk_reserve_v2` to false on checkout-api. Baskets return to the batched path and the inventory-api queue drains within a few minutes. This is the preferred fix because it needs no deploy and carries no data risk.

Do not scale or restart inventory-api to cope. Both give a few minutes of relief and the flood then returns, because every basket still makes one call per line.

## Rollback warning

Release 7.4.0 applied schema migration 0057 to orders-db. Version 7.3.2 cannot run against the migrated schema, so a rollback of checkout-api is refused and must not be forced. Anything touching orders needs the data-platform team (see `pol-change-approval`). Use the flag instead.

## Verification

inventory-api request rate returns near 120, its error rate falls under 1 percent, and the checkout-api error rate returns under 1 percent within about five minutes.
