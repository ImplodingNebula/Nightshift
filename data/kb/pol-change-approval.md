---
id: pol-change-approval
title: Policy - change approval during incidents
kind: policy
service: all
updated: 2026-10-01
owner: platform
---

## Actions that need a human's approval

Every action that changes the system needs the on-call human's approval first: restart, rollback, scale, set_flag, set_config, purge_cache, rotate_cert, failover and pause_job. Reading logs, metrics, deploys and topology needs none. State what you will do, on which service, and the expected effect before asking.

## Outward-facing actions

A customer-facing status update always needs the on-call human's approval, whatever the severity. Never post one on your own. Draft it, show it, and wait.

## Releases with schema migrations

A release whose deploy notes mention a schema migration must not be rolled back without the data-platform team. The old version may not run against the migrated schema. If a rollback is refused, use a flag or config change instead and ask data-platform about the migration separately.

## Change restrictions

Finance runs month-end close on the last working days of each month and may ask for no rollbacks on anything that touches orders. Honour the request and tell the on-call human which options remain. Prefer the least risky change first: a flag or config change before a restart, a restart before a rollback.
