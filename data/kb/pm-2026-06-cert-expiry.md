---
id: pm-2026-06-cert-expiry
title: Write-up - internal certificate expiry of 3 June 2026
kind: postmortem
service: auth-api
updated: 2026-06-05
owner: identity
---

## Summary

The internal TLS certificate used by edge-gateway to call auth-api expired at 04:00. Token checks failed and about 70 percent of customer requests returned 401 or 502 for 31 minutes.

## Timeline

- 04:00 certificate notAfter reached; handshake errors began at once.
- 04:08 on-call suspected a recent search release and rolled it back; nothing changed.
- 04:15 on-call restarted auth-api; the same expired certificate was loaded.
- 04:22 the handshake error text was read in the edge-gateway logs.
- 04:31 `rotate_cert` run on auth-api; errors stopped within two minutes.

## What we learned

- The exact time of the first error matched the certificate expiry to the minute. Start with the logs of the service doing the calling.
- Restarts and rollbacks cannot fix an expired certificate.
- A busy unrelated job, the nightly reindex, was a distraction for eight minutes.

## Follow-up

An alert now fires 14 days before any internal certificate expires. The runbook `rb-internal-cert-expiry` records the fix.
