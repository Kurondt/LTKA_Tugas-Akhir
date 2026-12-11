# Sentinel Go Backend API Contract

Reference specification for Frontend and AI Worker integration. All public endpoints are served by `backend/cmd/server` under `/api/*` and return JSON (except inline file previews).

Error responses use a consistent JSON envelope:

```json
{ "detail": "Human-readable error message." }
```

Every response includes an `X-Request-Id` header for log correlation.

---

## 1. Health & Observability

### `GET /api/health/live` (Public)

Liveness probe with no database or AI worker dependency.

- **200 OK**: `{"status": "ok"}`

### `GET /api/health` (Public)

Readiness probe checking PostgreSQL connectivity, indexed reference count, and AI worker status.

- **200 OK**:
  ```json
  {
    "status": "ok",
    "database": "postgresql",
    "orm": "GORM",
    "ai_available": true,
    "ai_configured": true,
    "model": "gpt-4o-mini",
    "vision_enabled": false,
    "demo_mode": false,
    "ai_required": true,
    "retrieval": "BM25",
    "reference_chunks": 28,
    "auth_enabled": false
  }
  ```
- **503 Service Unavailable**: PostgreSQL is unreachable.

### `GET /api/metrics`

Runtime HTTP and AI worker telemetry snapshot (`http_requests_total`, `http_4xx_total`, `http_5xx_total`, `worker_calls_total`, `worker_errors_total`, `worker_avg_duration_ms`).

### `POST /api/ai/check`

Forwards a connectivity probe to the AI worker (`/internal/ai/check`).

---

## 2. Authentication & RBAC

Controlled by `AUTH_ENABLED=true|false` (default `false` for local development). When enabled, all `/api/*` endpoints except `GET /api/health`, `GET /api/health/live`, and `POST /api/auth/login` require an active `HttpOnly` session cookie (`sentinel_session`).

| Role       | Permissions                                                          |
| ---------- | -------------------------------------------------------------------- |
| `verifier` | Full access to claims, extraction, reviews, file previews, read KB   |
| `admin`    | All `verifier` permissions plus `POST` and `DELETE /api/knowledge/*` |

### `POST /api/auth/login` (Public)

- **Request**: `{"username": "verifier1", "password": "secret-password"}`
- **200 OK**: Sets `sentinel_session` (`HttpOnly`, `SameSite=Lax`, `Secure` when `COOKIE_SECURE=true`) and returns:
  ```json
  {
    "user": {
      "id": "...",
      "username": "verifier1",
      "name": "Dr. Sari",
      "role": "verifier"
    }
  }
  ```
- **401 Unauthorized**: Invalid credentials.

### `POST /api/auth/logout`

Revokes the current session in PostgreSQL and clears the session cookie.

- **200 OK**: `{"status": "ok"}`

### `GET /api/auth/me`

- **200 OK**: `{"auth_enabled": true, "user": { ... }}` (when `AUTH_ENABLED=false` and not signed in, returns `{"auth_enabled": false, "user": null}`).
- **401 Unauthorized**: Unauthenticated when `AUTH_ENABLED=true`.

---

## 3. Document Extraction & Claim Lifecycle

### `POST /api/extract`

Accepts `multipart/form-data` with field `files` (1–10 files, max 10 MB each; `.pdf`, `.txt`, `.md`, `.png`, `.jpg`, `.jpeg`).

- When `STORAGE_DRIVER` is `local` or `obs`, files are persisted under a staging key before calling the AI worker (`/internal/extract`). If extraction fails, staged objects and DB metadata are cleaned up automatically.
- **200 OK**:
  ```json
  {
    "documents": [ ... ],
    "mode": "api",
    "message": "Review and correct extracted fields before analysis.",
    "upload_id": "a1b2c3d4...",
    "files": [
      {
        "id": "f1e2d3c4...",
        "upload_id": "a1b2c3d4...",
        "filename": "receipt.pdf",
        "content_type": "application/pdf",
        "size_bytes": 48210,
        "sha256": "...",
        "created_at": "2026-12-11T09:00:00Z"
      }
    ]
  }
  ```
  (`upload_id` and `files` are present when `STORAGE_DRIVER` is enabled.)

### `POST /api/claims`

Pre-filters candidate historical claims (via `claim_lookup_keys`) and relevant reference chunks (via PostgreSQL `tsvector` GIN FTS), invokes `/internal/analyze`, persists the claim and lookup keys transactionally, and binds any staged `upload_id` files to the new claim.

- **Request**:
  ```json
  {
    "title": "CLM-2026-0418 · RS Harapan Bunda",
    "documents": [ ... ],
    "use_ai": true,
    "upload_id": "optional-upload-id-from-extract"
  }
  ```
- **201 Created**: Full `Claim` object including `findings`, `risk_score`, `priority`, `warnings`, `references`, `files` (if uploaded with storage enabled), and `disclaimer`.

### `GET /api/claims`

Returns a JSON array of `ClaimSummary` items (backward-compatible with existing frontend) and sets the `X-Total-Count` header with the total matching count before pagination.

| Query Param     | Allowed Values                                                       | Default        |
| --------------- | -------------------------------------------------------------------- | -------------- |
| `sort`          | `created_desc`, `score_desc`, `priority_desc`                        | `created_desc` |
| `priority`      | `high`, `medium`, `low`                                              | All            |
| `review_status` | `unreviewed`, `needs_review`, `reviewed`, `acknowledged_resubmission` | All            |
| `search`        | Case-insensitive substring on `title` (max 200 chars)                | Empty          |
| `limit`         | Integer `1`–`100`                                                    | Unbounded      |
| `offset`        | Integer `>= 0`                                                       | `0`            |

- **200 OK**:
  ```json
  [
    {
      "id": "...",
      "created_at": "2026-12-11T09:00:00Z",
      "title": "CLM-2026-0418",
      "risk_score": 78,
      "priority": "high",
      "ai_status": "completed",
      "findings": [ ... ],
      "latest_review": {
        "id": 12,
        "created_at": "2026-12-11T09:05:00Z",
        "decision": "acknowledged_resubmission",
        "note": "Verified corrected resubmission.",
        "related_claim_id": "prior-claim-id",
        "reviewer_name": "Dr. Sari"
      }
    }
  ]
  ```
  (`latest_review` is `null` if the claim has no reviews.)
- **422 Unprocessable Entity**: Unsupported query parameter values.

### `GET /api/claims/{id}`

Returns the full `Claim` with preloaded `reviews` (chronological) and `files` metadata.

### `GET /api/claims/{id}/files/{file}`

Streams an original stored document attached to claim `{id}` where `{file}` matches either `file.id` or `file.filename`.

- **200 OK**: Raw file bytes with validated `Content-Type`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`.
- **404 Not Found**: Storage disabled, claim not found, or file not attached to this claim.

### `POST /api/claims/{id}/reviews`

Appends a new immutable reviewer decision record (never overwrites prior reviews). When signed in, `reviewer_id` and `reviewer_name` are populated automatically from the session.

- **Request**:
  ```json
  {
    "decision": "needs_review | reviewed | acknowledged_resubmission",
    "note": "Required explanation (3-4000 characters).",
    "related_claim_id": "optional-existing-claim-id"
  }
  ```
- **201 Created**: Saved `Review` record.
- **422 Unprocessable Entity**: Invalid decision, note length out of range, self-referencing `related_claim_id`, or unknown `related_claim_id`.

---

## 4. Knowledge Base & Supporting Endpoints

### `GET /api/knowledge`

Lists indexed reference documents grouped by `filename` with `pages` and `chunks` counts.

### `GET /api/knowledge/{filename}`

Returns all indexed chunks for `{filename}` ordered by `page ASC, id ASC` so verifiers and admins can inspect the parsed reference content.

- **200 OK**:
  ```json
  {
    "filename": "policy.pdf",
    "pages": 2,
    "chunks": [
      {
        "id": "a1b2c3d4...",
        "filename": "policy.pdf",
        "page": 1,
        "text": "..."
      }
    ]
  }
  ```
- **404 Not Found**: No indexed chunks matched `{filename}`.

### `POST /api/knowledge` (`admin` role when `AUTH_ENABLED=true`)

Accepts `multipart/form-data` (`files`, 1–10 files), extracts chunks via `/internal/knowledge/prepare`, and upserts into `reference_chunks`.

### `DELETE /api/knowledge/{filename}` (`admin` role when `AUTH_ENABLED=true`)

Deletes all chunks matching `{filename}` inside a database transaction.

- **200 OK**: `{"filename": "policy.pdf", "deleted_chunks": 12, "total_chunks": 40}`
- **404 Not Found**: No chunks matched `{filename}`.

### `POST /api/chat`

Pre-filters candidate reference chunks via PostgreSQL FTS and forwards the question and optional claim documents to `/internal/chat`.

### `GET /api/datasets/prepared[/{id}]` & `GET /api/datasets/synthea[/{id}]`

Read-only endpoints serving prepared synthetic dataset cases from `DATASET_PATH`.

---

## 5. Internal Go ↔ Python AI Worker Security

When `INTERNAL_API_TOKEN` is set on both services, the Go backend attaches `X-Internal-Token: <token>` to every `/internal/*` request, and the Python AI worker rejects missing or mismatched tokens on all `/internal/*` routes (except `/internal/health`) with HTTP `401` using constant-time comparison.
