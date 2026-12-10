---
id: pol-incident-severity
title: Policy - incident severity
kind: policy
service: all
updated: 2026-09-15
owner: platform
---

## How severity is judged

Severity follows customer impact, not the number of alarms. Sev 1: customers cannot buy or sign in at all. Sev 2: a major path is partly failing, for example 5 to 30 percent of checkouts erroring. Sev 3: a minor path is degraded or one non-essential feature is down. Sev 4: no customer impact yet.

## Reading service health

A service is failing when its error rate is above roughly 7.5 percent or its p95 latency is above about four times its baseline. It is degraded above roughly 2.7 percent errors or twice its baseline latency. High CPU, disk or cache metrics are clues, not impact on their own.

## When to post a customer status update

Post a customer-facing update for any Sev 1 or Sev 2 that has lasted more than 15 minutes, or sooner if customers cannot pay. Always do so when the cause is outside our control, such as a card provider outage. The on-call human approves each update; see `pol-change-approval` and `pol-status-updates`.

## External causes

When a third party is the cause, we do not fix it. Protect orders with the available fallback, keep customers informed and watch the provider status.
