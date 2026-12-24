# VersaTill POS — Architecture Decisions and Interface Contracts (WO-VT-001)

Date: 2026-12-23
Work order: WO-VT-001 — Architecture decisions and interface contracts
Status: Decisions recorded from user review (2026-12-23). All open
questions answered; ready for approval before implementation.

Source baseline: `PROGRESS.md`, `README.md`, `Revised_Roadmap.md`,
`ARCHITECTURE_ASSESSMENT.md`.

## 1. Purpose

This document records the architecture decisions needed before Phase 1
implementation. It also defines the boundaries that later work orders must
respect. Each decision includes context, the decision, rationale,
alternatives considered and consequences.

## 2. Architecture decision records

### ADR-001 — Deployment shape

Context: Small businesses may have one till or several. Internet may be
unreliable.

Decision: The default product is a single-terminal local installation
(Mode A). Multi-till is an optional LAN deployment (Mode B) using one
designated local business server. Remote/cloud services are optional and
never required for ordinary local sales.

Rationale: Keeps the common case simple. Avoids forcing network
infrastructure on a one-till shop.

Alternatives considered: Mandatory cloud SaaS (rejected: conflicts with
offline-first and local data ownership); multi-master replication
(rejected: hard to reason about and test).

Consequences: Two supported installation paths must be documented and
tested. Single-till path must stay as simple as today.

### ADR-002 — Data ownership

Context: Each business owns its data. Hosting models may change later.

Decision: Each installation owns one business database. Do not introduce
shared-database tenant filtering now. Store a stable business identity
and profile in the database. Revisit multi-tenant hosting only if a
hosted model is approved later.

Rationale: Avoids premature complexity and protects existing customers.

Consequences: Business identity fields are added to the profile. No
cross-business queries.

### ADR-003 — Offline-first sales

Context: Sales must continue without internet.

Decision: Ordinary checkout, refunds, stock, customers and shifts work
against the local database only. Remote services may enhance but never
block local trading. Local LAN server availability is separate from
internet availability.

Rationale: Core product promise.

Consequences: UI and status must distinguish local server, LAN and
internet states. Remote failures are surfaced, not fatal.

### ADR-004 — Preserve working code

Context: Large parts of the till work today.

Decision: Refactor only where a demonstrated requirement or defect
justifies it. Prefer bounded changes. Keep IPC contracts stable or
version them. Do not rewrite the app, replace SQLite, or reorganise into
a monorepo without an approved plan.

Rationale: Reduces risk and preserves verified behaviour.

Consequences: Some legacy structure remains. New modules must integrate
with existing patterns.

### ADR-005 — Universal catalogue

Context: Businesses sell stock items, non-stock items and services.

Decision: Catalogue entries have a type: stock item, non-stock item or
service. Sale-line representation stays common. Stock deductions happen
only for stock items. Service and non-stock entries never create stock
movements. Variants, units of measure, batches, serials and composites
are added through explicit extensions, not ad hoc columns.

Rationale: Avoids forcing services to carry artificial stock.

Consequences: `item_type` already supports STOCKED/SERVICE/BATCHED; needs
consistent handling and deactivation (WO-VT-011).

### ADR-006 — Append-only financial and stock events

Context: Balances and quantities must be auditable and recoverable.

Decision: Financial and stock changes are recorded as linked events and
movements. Balances and quantities are derived or maintained as
controlled projections. Do not overwrite or delete historical records to
simulate refunds or corrections. Use linked reversal/adjustment records.

Rationale: Prevents silent data loss and supports reconciliation.

Consequences: New return/refund and adjustment flows must create linked
records (WO-VT-020). Customer balance becomes a projection of ledger
entries (WO-VT-032).

### ADR-007 — Business configuration model

Context: Business type, capability, permission and terminal are
different concepts.

Decision: Separate:
- Business profile: identity and settings of the installed business.
- Business category/template: initial defaults (retail, restaurant,
  pharmacy, salon, electronics, services).
- Capability/module: functional area enabled for the business.
- Permission: whether a user may perform an operation.
- Terminal: a registered till or device.
- Outlet: a physical location, only when more than one is needed.

A category applies defaults but does not lock the business into a rigid
schema. Capabilities can be combined (for example retail plus services).
Permissions are independent from capability state.

Rationale: Supports mixed businesses without forcing unrelated modules.

Consequences: Add business profile and capability storage (WO-VT-012,
WO-VT-041). Existing presets remain usable during migration.

### ADR-008 — Multi-till authority

Context: Two tills must not oversell stock or exceed credit limits.

Decision: Multi-till mode uses one designated local business server as
the transaction authority. Terminals route sales, refunds, stock
movements, customer payments and shifts through that authority. No
multi-master replication. A terminal may have a controlled offline
fallback only if its conflict and recovery behaviour is explicitly
designed and tested.

Rationale: Avoids unsafe replication and gives a single source of truth.

Consequences: Phase 3 work (WO-VT-030..034) required before multi-till
sales. Single-till path remains unchanged.

### ADR-009 — Integration adapters

Context: Daraja and eTIMS need external onboarding and credentials.

Decision: Define provider-neutral interfaces now. Core checkout does not
depend on provider libraries or credentials. Live provider calls are
blocked until external readiness is confirmed. Manual M-Pesa reference
recording remains until a live adapter is approved.

Rationale: Keeps core sales working and avoids premature assumptions.

Consequences: WO-VT-060 and WO-VT-061 are design-only. Held work orders
WO-VT-062..065 stay unscheduled.

### ADR-010 — Migration strategy

Context: Customer databases must survive upgrades.

Decision: Migrations are incremental, repeatable where feasible and
tested against copies of older databases. No database reset to make a
migration pass. Existing receipts and transactions remain readable. Add
a migration version record before large schema growth.

Rationale: Protects customer data and supports rollback.

Consequences: Schema work in WO-VT-011/012 must include migration tests.

## 3. Deployment diagrams (text)

### Mode A — Single terminal

```
[Electron app] --local--> [SQLite DB file]
        |
        +-- optional --> [Cloud server] (sync + owner portal)
```

No local server process. Cloud is optional.

### Mode B — Multi-till (future)

```
[Terminal A] \
[Terminal B]  --> [Local business server] --> [Business SQLite DB]
[Terminal C] /          |
                        +-- optional --> [Remote/cloud services]
```

The local business server owns the authority. Terminals are clients.
Remote services are optional.

## 4. Domain glossary (initial)

- Business profile: identity and settings of one installed business.
- Business category/template: initial configuration defaults.
- Capability: a functional area enabled for the business.
- Permission: whether a user may perform an operation.
- Terminal: a registered till or device.
- Outlet: a physical business location.
- Catalogue entry: a sellable item, non-stock item or service.
- Stock item: quantity-tracked catalogue entry.
- Service: non-stock catalogue entry with no stock deduction.
- Composite item: entry made of components.
- Bundle/package: configurable group of entries.
- Shift: an open period of till operation with counts.
- Order: a sale with lines, payments and status.
- Return/refund: linked reversal of selected lines.
- Stock movement: auditable quantity change with reason and source.
- Customer ledger entry: append-only credit/payment/adjustment record.
- Outbox event: a queued change waiting to sync.
- Pull change: a server change applied to a till.
- Local business server: designated authority for multi-till.
- Remote service: optional cloud or off-site capability.

## 5. Local business server API boundary (proposal)

This is a proposal for review. It is not implemented.

Transport: HTTP over LAN. Authentication required for every endpoint.
Requests and responses use JSON. Money in integer minor units.

Resource groups:

- Identity: business profile, capabilities, terminal registration.
- Catalogue: items, categories, stock levels.
- Sales: orders, order lines, payments, returns/refunds.
- Customers: customer profile, credit balance, ledger.
- Stock: movements, stocktake, receiving.
- Shifts: open, close, Z-report.
- Users: user profile, PIN verification, permissions.
- Sync/status: health, last backup, pending operations.

Rules:

- The server validates every request; renderer state is never trusted.
- Writes that touch money or stock are atomic transactions.
- Retries must be idempotent (use client-provided idempotency keys).
- Terminals authenticate with a terminal credential plus user PIN.
- No endpoint exposes another business's data.

Example future endpoints (illustrative only):

- `POST /api/v1/sales` — create a sale.
- `POST /api/v1/sales/{id}/void` — void a sale.
- `POST /api/v1/sales/{id}/returns` — partial return.
- `POST /api/v1/stock/movements` — stock movement.
- `POST /api/v1/customers/{id}/payments` — credit payment.
- `POST /api/v1/shifts/{id}/close` — close shift.

These are placeholders for design discussion, not a committed API.

## 6. Data ownership and authority matrix

| Data area | Single-till mode | Multi-till mode |
| :--- | :--- | :--- |
| Catalogue | Till owns | Server owns; terminals read/write via server |
| Stock quantities | Till owns | Server owns |
| Orders | Till owns | Server owns |
| Payments | Till owns | Server owns |
| Customer credit balance | Till owns (ledger) | Server owns (ledger) |
| Shifts | Till owns | Server owns |
| Users and permissions | Till owns | Server owns |
| Printer settings | Till owns | Till owns |
| Terminal name | Till owns | Till owns |
| Sync config | Till owns | Till owns |

Rule: In multi-till mode, terminals never write directly to the shared
database. They call the server.

## 7. Integration interface contracts (design only)

### 7.1 Payment provider interface

States: pending, successful, failed, cancelled, expired, reversed.

Rules:
- A payment is successful only after a trusted provider confirmation is
  validated and reconciled.
- Initiating a prompt, a user cancellation or a timeout does not mark
  the sale paid.
- Manual M-Pesa reference recording remains until a live adapter is
  approved.
- Idempotency keys prevent duplicate payments on retry.

Provider adapter responsibilities:
- Initiate payment and return a pending state.
- Receive and validate provider callbacks/webhooks.
- Map provider results to payment states.
- Support reconciliation references.

Core checkout does not import provider libraries.

### 7.2 Fiscal (eTIMS) interface

Lifecycle: pending submission, accepted, rejected, retry required,
reconciled.

Rules:
- Fiscalisation is separate from sale creation.
- Ordinary sales can run without an eTIMS adapter in development/test
  mode.
- Do not claim that ordinary receipts are KRA fiscal invoices.
- Credit-note and refund records can later map to the confirmed fiscal
  process.
- No live submission, signing or certification is implemented now.

Storage (to be confirmed by the KRA technical specification):
- External fiscal identifiers, response data, QR/reference information,
  audit logs.

### 7.3 Integration hold conditions

Live Daraja and eTIMS work orders stay unscheduled until external
prerequisites are confirmed (onboarding, credentials, callback hosting,
technical specification, approvals). These are not application features.

## 8. Migration strategy (initial)

1. Add migration version tracking before large schema changes.
2. Migrate existing vertical presets to business profile + capabilities
   without losing data (WO-VT-012).
3. Introduce universal item types without changing existing item
   records; default existing items to their current type.
4. Add deactivation without removing historical references.
5. Test every migration against a copy of an older database.
6. Keep a documented rollback/recovery path.

## 9. Security and access (initial)

- Enforce permissions at the trusted boundary (main process / server),
  not only by hiding UI.
- No default production credentials.
- PIN hashes use scrypt (already in place).
- Secrets are not logged or committed.
- Portal sessions expire and can be revoked (future work).

## 10. Open questions for approval

Decisions recorded from user review:

1. Mode B (multi-till) must be shipped in the first release. Approved.
2. Electronics and cyber cafe extensions must be in the first release.
   Approved.
3. Remote/cloud services must ship in the first release. Approved.

4. Is the proposed local business server API boundary acceptable, or
   should it be simpler? Approved: full proposal (all listed resource
   groups).

## 11. Approval gate

All decisions in section 2 and all open questions in section 10 are now
recorded. Implementation may start once the user gives final approval to
this document.