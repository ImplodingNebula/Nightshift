---
id: rb-orders-db-vacuum
title: Orders database - scheduled vacuum and bloat
kind: runbook
service: orders-db
updated: 2026-02-19
owner: data-platform
---

## Purpose

Describes the weekly vacuum of orders-db and what to do when table bloat grows between runs. It does not cover connection or outage problems.

## Schedule

The vacuum runs on Sundays at 03:00. Disk use normally falls by two or three points afterwards. `disk_used` sits near 61 percent.

## Checks

1. Compare the size of the reservations and payments tables with last week.
2. Check for long-running transactions that stop the vacuum from reclaiming space.

## Remediation

Run a manual vacuum of the largest table during a quiet period. Do not run a full vacuum during trading hours, because it takes a lock on the table.

## Verification

Table size drops and `disk_used` falls by at least two points within an hour.
