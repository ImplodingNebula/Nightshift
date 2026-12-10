---
id: rb-internal-cert-expiry
title: Internal TLS certificate expiry between edge-gateway and auth-api
kind: runbook
service: auth-api
updated: 2026-07-08
owner: identity
---

## Symptoms

A large share of requests return 401 or 502 at the same moment, often on the hour or at a round time such as 02:00. Sign-in, storefront and checkout all fail together. edge-gateway logs "TLS handshake with auth-api failed: certificate has expired". auth-api logs "bad certificate ... client certificate expired".

## Checks

1. Read the edge-gateway and auth-api logs for the words "certificate" and "expired", and note the notAfter time.
2. Confirm the first failure matches that time to the minute.
3. Check recent deploys. A certificate expiry does not depend on a release, so an unrelated release is not the cause.
4. Compare with services that look guilty but are not: a busy job such as the nightly search reindex does not cause 401 responses.

## Remediation

Rotate the internal certificate with `rotate_cert` on auth-api. This issues a new certificate pair and edge-gateway loads it without a restart. Rotating on edge-gateway also works and reissues the client certificate only.

Restarting auth-api or edge-gateway does not help. They simply reload the same expired certificate.

## Verification

The handshake errors stop within two minutes. The 401 rate on edge-gateway returns to normal and sign-in works. Raise a ticket to move the certificate to automatic renewal.
