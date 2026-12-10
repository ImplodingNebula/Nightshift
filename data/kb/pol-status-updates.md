---
id: pol-status-updates
title: Policy - wording customer status updates
kind: policy
service: all
updated: 2026-09-15
owner: platform
---

## Principles

A status update is for customers, not engineers. Say what customers experience, what we are doing, and when we will update next. Keep it to three or four sentences in calm, plain language.

## What to include

- What is affected, for example "some card payments are failing".
- What still works, for example "browsing and search are unaffected".
- That we are working on it, and the time of the next update.
- When an order is safe, for example "orders placed now will be accepted and charged once payments recover".

## What to leave out

Do not name internal services, versions, people or technical causes. Do not guess a resolution time. Do not blame a third party by name unless they have published their own incident. Do not promise compensation.

## Approval and follow-up

Every update needs the on-call human's approval before it is posted; see `pol-change-approval`. Post a follow-up when the issue is resolved, or every 30 minutes if it is not.

Example: "Some customers are seeing errors when paying by card. Browsing is unaffected. We are working on it and will update at 15:30."
