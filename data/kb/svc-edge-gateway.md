---
id: svc-edge-gateway
title: Edge gateway - service notes
kind: service
service: edge-gateway
updated: 2026-07-08
owner: platform
---

## What it does

edge-gateway is the public entry point. It terminates customer TLS, checks tokens with auth-api and routes requests to storefront-web, checkout-api, catalog-api, search-api and auth-api.

## Normal ranges

Error rate under 0.5 percent, p95 latency about 180 ms, about 640 requests per second, four replicas. Config: `upstream_timeout_ms` 8000 and `rate_limit_rps` 1200.

## Reading its errors

edge-gateway reports problems from services behind it, so a high error rate here is a symptom, not a cause. Read its logs for the real signal: "upstream ... slow" points at a backend; "TLS handshake ... failed" points at certificates.

## Internal certificate

It presents a client certificate named `edge-gateway-internal` to auth-api. If it expires, token checks fail and customers see 401 or 502. Fix with `rotate_cert`; see `rb-internal-cert-expiry`.

## Safe and unsafe actions

Restarting edge-gateway drops customer connections briefly and reloads the same certificate, so it never fixes an expiry.
