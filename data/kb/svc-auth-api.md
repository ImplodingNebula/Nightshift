---
id: svc-auth-api
title: Sign-in API - service notes
kind: service
service: auth-api
updated: 2026-07-08
owner: identity
---

## What it does

auth-api handles sessions, sign-in and token checks for every other service. It stores sessions in session-cache. edge-gateway calls it over mutually authenticated TLS for every request.

## Normal ranges

Error rate under 0.2 percent, p95 latency about 90 ms, about 700 requests per second, four replicas. Tokens last `token_ttl_s` 900 seconds.

## Internal certificate

The certificate pair used between edge-gateway and auth-api is issued by the internal certificate authority and lasts one year. It is rotated with `rotate_cert` on auth-api. If it expires, every token check fails at once; see `rb-internal-cert-expiry` and `pm-2026-06-cert-expiry`.

## Other failure modes

- Sign-in works on retry only: sessions are being evicted from session-cache. See `svc-session-cache`.
- Slow token checks: check session-cache latency before auth-api.

## Safe and unsafe actions

Restarting auth-api drops no data but does not fix certificate or cache problems. Rotating the certificate needs approval; see `pol-change-approval`.
