# VersaTill POS --- Revised Product Roadmap and Implementation Work Orders

**Document:** Revised Roadmap\
**Product:** VersaTill POS\
**Revision:** 1.0\
**Date:** 23 December 2026\
**Status:** Proposed baseline for future implementation\
**Supersedes:** Earlier roadmap assumptions where they conflict with
this document\
**Source baseline:** `PROGRESS.md` and `README.md` supplied on 23
December 2026

------------------------------------------------------------------------

## 1. Purpose and authority

This document defines the recommended product direction, target
architecture, phased delivery sequence, implementation work orders,
dependencies, constraints and acceptance criteria for VersaTill.

It is intended to guide coding agents and implementation reviews. Each
work order must be treated as a bounded change with explicit scope and
verification. A work order is not permission to rewrite unrelated parts
of the application.

This roadmap is based on the supplied implementation summary and README.
It is not a source-code audit. Before changing an area, the implementing
agent must inspect the actual repository and report any difference
between the documented state and the code.

### 1.1 Product direction

VersaTill is a commercially distributed, offline-first POS product for
small businesses. Each customer business installs and owns its own
system and business data. The product supports different business types
through a shared POS engine and optional business capabilities.

The primary product proposition is:

> One POS product, one common business engine, configurable business
> capabilities, and locally owned business data.

### 1.2 Strategic decisions

  -----------------------------------------------------------------------
  Area                                Decision
  ----------------------------------- -----------------------------------
  Primary market                      Small businesses

  Commercial model                    Product sold to independent
                                      businesses

  Primary deployment                  Local installation owned by each
                                      business

  Operating model                     Offline-first; internet is not
                                      required for ordinary local sales

  Database                            Independent business database per
                                      installation

  Multi-till                          Optional LAN deployment for
                                      businesses that need it

  Business coverage                   Multiple business types using a
                                      common engine

  Specialised functionality           Optional capabilities/modules

  Cloud                               Supplementary and optional; not a
                                      prerequisite for trading

  Technology baseline                 Electron, React, TypeScript, SQLite
                                      and existing Node.js server

  Daraja and eTIMS                    Architectural boundaries defined
                                      now; live integration
                                      implementation held until external
                                      prerequisites are ready
  -----------------------------------------------------------------------

### 1.3 Product boundaries

VersaTill should manage everyday sales and operational activity. It
should not become a full ERP.

**In scope:** - Product and service sales. - Payments and refunds. -
Customers and customer balances. - Inventory and stock movements where
applicable. - Suppliers and purchasing/receiving at a practical
small-business level. - Staff, permissions and shifts. - Cash movements
and basic expenses. - Receipts and operational reports. - Optional
business-specific workflows. - Local backups, restoration, updates and
licensing.

**Not a core objective:** - Full general ledger and financial
accounting. - Full payroll. - Enterprise procurement and supply-chain
management. - Enterprise multi-company consolidation. - Mandatory
centrally hosted SaaS operation. - Complex multi-master replication.

Integrations with accounting or other business systems may be considered
later without turning VersaTill into those systems.

------------------------------------------------------------------------

## 2. Current implementation baseline

The following items are recorded as implemented in the supplied
`PROGRESS.md`. They must be treated as existing assets unless repository
inspection proves otherwise.

### 2.1 Foundations

-   Electron, React 19, TypeScript, Zustand and typed `window.posApi`
    IPC bridge.
-   Context isolation enabled and Node integration disabled.
-   Local SQLite through `better-sqlite3`, WAL mode and foreign keys.
-   UUIDv7 local identifiers.
-   Monetary values stored as integer minor units.
-   Existing schema migrations and seed data.
-   PIN authentication with scrypt hashes and role-based users.

### 2.2 Core till

-   Shift opening, handover gate, closing counts and variance.
-   Z-report preview and shift totals.
-   Catalog browsing, search and barcode/SKU matching.
-   Cart, discounts, VAT inclusive/exclusive calculations and staff
    commissions.
-   Checkout for direct sales, dine-in, takeaway and service checkout.
-   Split tender, held orders, order detail and full-order void.
-   Stock movement ledger for sales, restocks, adjustments and void
    returns.
-   Till catalog creation/editing with manager PIN control.
-   Pharmacy batches, FEFO and expiry blocking.
-   Restaurant table tags and kitchen/bar ticket routing.
-   Salon staff assignment and commissions.
-   Keyboard shortcuts and customer display.

### 2.3 Printing and devices

-   OS printer support.
-   ESC/POS over LAN and serial.
-   Receipt, kitchen and bar printer routing.
-   Receipt and kitchen-ticket reprint.
-   USB keyboard-wedge barcode scanner support.
-   RS-232 scale polling and USB ESC/POS support remain unimplemented.

### 2.4 Existing sync and portal

-   Outbox-based push with event IDs, retries and dead-letter handling.
-   Pull feed and stored cursor for catalog, category and user changes.
-   Existing Node.js cloud server and SQLite database.
-   Owner portal with dashboard, catalog, categories, orders, debtors,
    terminals and user management.
-   Terminal presence and basic sync configuration.
-   The current model uses local till databases and a separate cloud
    database. It is not yet a defined authoritative local LAN server
    model.

### 2.5 Payments and customer credit

-   Cash, manually confirmed M-Pesa, card and customer-credit tender
    types.
-   Split tender.
-   Customer credit limits and balances.
-   Customer ledger entries for credit sale, payment and void
    adjustment.
-   Customer debt collection and Z-report cash treatment.
-   Daraja STK Push/C2B integration is not implemented.

### 2.6 Known gaps from the current report

-   Partial returns, refunds and credit notes.
-   Item variants and units of measure.
-   Purchase orders and supplier receiving.
-   Stocktake and formal stock reconciliation.
-   Item deactivation from the till.
-   Price tiers.
-   More complete customer and supplier workflows.
-   Multi-terminal LAN architecture and shared transaction authority.
-   Robust customer/stock conflict handling across independent offline
    tills.
-   Portal roles and multiple portal accounts.
-   Setup wizard, packaging, signed updates, backups/restore, load
    testing and commercial hardening.
-   KRA eTIMS integration.
-   Several vertical-specific features such as restaurant
    modifiers/recipes/floor plan and salon appointments.

### 2.7 Existing verification

The supplied report records successful TypeScript checks, builds, and
headless tests covering credit, portal authentication and user
management, catalog changes, stock sync and selected sync races. It also
records screens that have not yet received visual verification.

These results should be preserved as the starting regression baseline.
They do not replace broader integration, recovery, multi-terminal or
production security testing.

------------------------------------------------------------------------

## 3. Target architecture

### 3.1 Architectural principles

1.  **Preserve working code.** Refactor only where a demonstrated
    requirement or defect justifies it.
2.  **Keep ordinary sales local.** Internet or cloud availability must
    not be required for local checkout.
3.  **One business database per installation.** Do not introduce
    SaaS-style tenant complexity into the initial local product.
4.  **Use a shared core.** Business types configure and extend the
    common engine rather than creating separate applications.
5.  **Separate business rules from UI and infrastructure.** React
    components and Electron IPC handlers should not own critical
    business rules.
6.  **Use explicit transaction boundaries.** Financial and stock changes
    must be atomic and auditable.
7.  **Use append-only records for financial and stock events.** Balances
    and quantities should be derived or maintained as controlled
    projections, not trusted as independently overwritten snapshots.
8.  **Design for optional LAN operation.** A single-till installation
    must remain simple; multi-till operation should use a designated
    local authority.
9.  **Keep integrations behind adapters.** External provider-specific
    behaviour must not leak into core sales workflows.
10. **Make recovery a product feature.** Backups, restore, migration and
    update recovery are part of commercial readiness.

### 3.2 Recommended deployment modes

#### Mode A --- Single-terminal local installation

-   One Windows computer.
-   One local SQLite database.
-   The application can trade without internet.
-   Local backup and restore.
-   No cloud account required for ordinary operation.

This should be the simplest installation and the default for a small
business with one till.

#### Mode B --- Local business server with LAN terminals

-   One designated computer hosts the authoritative business database
    and local business API.
-   Other terminals connect over the local network.
-   Sales, payments, customer balances, stock and order identifiers are
    coordinated through the local authority.
-   The server and terminals continue operating when internet access is
    unavailable.
-   The system must define what happens when the local server or LAN is
    unavailable.

Do not implement multi-master SQLite replication as a shortcut. A
terminal may have a controlled offline fallback only if its conflict and
recovery behaviour is explicitly designed and tested.

#### Optional remote/cloud services

Cloud services may later provide off-site backup, remote owner access,
reporting or support. They must not be confused with the local LAN
server and must not be required for ordinary local checkout.

### 3.3 Business configuration model

Separate the following concepts:

  -----------------------------------------------------------------------
  Concept                             Meaning
  ----------------------------------- -----------------------------------
  Business profile                    The identity and settings of the
                                      installed business

  Business category/template          Initial configuration defaults,
                                      e.g. retail, restaurant, pharmacy,
                                      salon, electronics or services

  Capability/module                   A functional area enabled for the
                                      business

  Permission                          Whether a particular user may
                                      perform an operation

  Terminal                            A registered till or device
                                      belonging to the business

  Outlet                              A physical business location, if
                                      the installation needs more than
                                      one
  -----------------------------------------------------------------------

A category should apply sensible defaults, not lock a business into a
rigid schema. A business may combine retail and services, for example.

For the initial local product, each database belongs to one business.
Store a stable business identity and profile, but do not introduce
shared-database tenant filtering everywhere unless a later hosting model
requires it.

### 3.4 Universal catalogue model

The catalogue should support at least:

  Entry type       Stock behaviour                    Example
  ---------------- ---------------------------------- ---------------------------
  Stock item       Quantity tracked                   Laptop, medicine, grocery
  Non-stock item   No quantity tracking               Delivery charge
  Service          No stock deduction                 Repair, haircut, printing
  Composite item   Components may be deducted         Prepared meal
  Bundle/package   Configurable component behaviour   Computer package

Do not force services to have artificial stock quantities. Keep
sale-line and pricing behaviour common while applying type-specific
fulfilment and stock rules.

Variants, units of measure, batch tracking, serial tracking and recipes
should be introduced through explicit extensions rather than ad hoc
columns that make every item type complicated.

### 3.5 Suggested logical code boundaries

This is a target separation, not an instruction to immediately
reorganise the repository into a monorepo.

-   **Presentation:** React screens, components and Zustand UI state.
-   **Application:** use cases such as complete sale, refund sale,
    receive stock, close shift and receive customer payment.
-   **Domain:** business entities, invariants and calculations.
-   **Infrastructure:** SQLite repositories, printing, filesystem, IPC
    and network clients.
-   **Business server:** local API, authentication, transaction
    coordination and terminal registration.
-   **Optional modules:** retail, restaurant, pharmacy, salon,
    electronics and service workflows.
-   **Integration adapters:** future payment and fiscal providers.

Critical rules such as refund eligibility, stock movement, credit limits
and shift closing must not exist only in UI code.

------------------------------------------------------------------------

## 4. Work order execution rules

Every work order below is mandatory only when its phase is approved for
implementation. Agents must:

-   Inspect relevant code and schema before changing anything.
-   Report the actual files, functions, tables and tests involved.
-   Identify deviations from this roadmap before proceeding.
-   Preserve existing behaviour unless the work order explicitly changes
    it.
-   Avoid unrelated refactoring, broad renaming and speculative
    abstractions.
-   Avoid replacing working functionality merely to match the suggested
    folder structure.
-   Use migrations for schema changes; never silently recreate or reset
    a customer database.
-   Preserve old records and receipt access.
-   Keep money in integer minor units; do not introduce floating-point
    monetary storage.
-   Use database transactions for related financial and stock changes.
-   Ensure retries are idempotent where operations can be retried.
-   Add or update automated tests for every changed rule.
-   Run existing regression tests and report exact results.
-   Never test against or reset a real customer database.
-   Document any manual visual or hardware verification that cannot be
    automated.
-   Stop and request a decision when an implementation would violate an
    existing constraint or require an unapproved architectural change.

Each work order must finish with: 1. Summary of changes. 2. Files
changed. 3. Database migrations, if any. 4. Tests added or changed. 5.
Commands run and results. 6. Backward-compatibility assessment. 7. Known
limitations and follow-up work. 8. Commit hash or clear uncommitted
status.

------------------------------------------------------------------------

# 5. Phased implementation roadmap

## Phase 0 --- Repository assessment and architecture lock

**Objective:** Establish the real code baseline and agree the minimum
architectural changes before modifying core behaviour.

### WO-VT-000 --- Repository and architecture assessment

**Scope** - Inspect the current repository structure, package scripts
and application entry points. - Trace a complete sale from UI action
through Zustand, IPC, Electron main process, repository/database and
receipt output. - Trace full-order void and stock restoration. - Trace
customer credit sale, payment, ledger update and sync event. - Trace
stock adjustment, restock and sale deduction. - Trace outbox push, pull
cursor, retries, dead-letter handling and cloud application. - Inspect
schema migrations and database initialisation. - Identify which business
rules are in UI, IPC, repositories and server code. - Identify the
current boundary between local till database and cloud database.

**Required output** - Current architecture diagram. - Data-flow diagrams
for sale, void, credit payment and stock movement. - Table/entity
inventory. - Risk register covering concurrency, data integrity,
security, backups and migration. - File-level refactoring
recommendations classified as: retain, improve, defer or replace. -
Proposed smallest viable implementation sequence.

**Acceptance criteria** - All findings cite actual repository paths and
symbols. - No code or database changes are made in this assessment work
order. - Existing tests/build commands and baseline results are
recorded. - The assessment identifies whether the proposed local
business server can be introduced incrementally.

**Non-goals** - No monorepo migration. - No database rewrite. - No new
sync implementation. - No new business vertical.

### WO-VT-001 --- Architecture decisions and interface contracts

**Scope** - Record decisions for single-terminal local and optional LAN
multi-terminal operation. - Define the responsibilities of desktop
client, local business server, local database and optional remote
services. - Define business profile, business category, capability,
permission, outlet and terminal concepts. - Define universal catalogue
entry types. - Define boundaries for payment and fiscal integrations. -
Define event/ledger principles for customer balances and inventory. -
Define a migration strategy from current till/cloud arrangement to the
target local deployment without requiring an immediate conversion.

**Required output** - Architecture decision records (ADRs). - Component
and deployment diagrams. - Initial domain glossary. - API boundary
proposal for a future local business server. - Data ownership and
authority matrix. - Integration interface contracts for future Daraja
and eTIMS work, without live provider implementation.

**Acceptance criteria** - Every major architectural decision has a
rationale and alternatives considered. - The design preserves
single-terminal simplicity. - Cloud is not required for ordinary
sales. - No shared multi-tenant SaaS database is introduced. - No
implementation starts until the user approves the architecture
decisions.

**Phase gate:** Phase 0 ends with an approved architecture and a
prioritised implementation backlog.

------------------------------------------------------------------------

## Phase 1 --- Stabilise and separate the common POS engine

**Objective:** Make the existing core easier to extend without changing
the working user experience unnecessarily.

### WO-VT-010 --- Domain and application boundary extraction

**Scope** - Identify business rules currently embedded in React
components, Zustand actions and Electron IPC handlers. - Extract only
high-value rules into testable domain/application functions or
services. - Prioritise pricing/VAT, checkout validation, credit-limit
validation, stock movement decisions, void rules and shift closing. -
Keep Electron-specific and SQLite-specific operations in infrastructure
boundaries. - Retain existing IPC contracts where possible; introduce
versioned or backward-compatible changes when necessary.

**Constraints** - Do not rewrite the full application. - Do not
introduce a heavyweight framework or dependency-injection container
without a demonstrated need. - Do not change the public behaviour of
existing workflows without tests and an explicit reason. - Keep the
typed preload bridge and context isolation.

**Acceptance criteria** - Critical calculations and invariants can be
tested without rendering React or starting Electron. - Existing checkout
and credit tests continue to pass. - No business rule is duplicated
between renderer and main process. - TypeScript builds remain clean.

### WO-VT-011 --- Universal product and service catalogue foundation

**Scope** - Inspect the current item schema and all consumers before
designing changes. - Introduce a clear item/service classification
supporting stock item, non-stock item and service. - Ensure service and
non-stock entries do not create meaningless stock movements. - Keep
sale-line representation common across catalogue types. - Preserve
current retail, restaurant, pharmacy and salon seed data and existing
records. - Define extension points for composite items, bundles,
variants, serial numbers and batch tracking without implementing all of
them in this work order. - Add safe item deactivation/archiving while
preserving historical sale references.

**Acceptance criteria** - Existing items migrate without loss or
unexpected type changes. - A service can be sold without stock
deduction. - A stock item continues to deduct stock correctly. -
Deactivated items cannot be newly sold but remain visible in historical
orders. - Search, barcode, SKU and existing catalog operations continue
to work. - Migration is repeatable and tested against a copy of an older
database.

### WO-VT-012 --- Business profile and configuration foundation

**Scope** - Add a durable business profile containing stable business
identity and basic business settings. - Separate business
category/template from enabled capabilities. - Store enabled
capabilities and relevant configuration in a versioned, validated
manner. - Preserve current vertical preset behaviour during migration. -
Allow a business configuration to combine retail and service
capabilities. - Keep user permissions separate from capability
enablement.

**Acceptance criteria** - Existing installations receive a safe default
profile through migration. - Existing four presets remain usable. -
Changing a category does not delete catalog items, orders or business
history. - Disabling a capability does not delete its data. -
Unsupported or malformed configuration is rejected safely.

### WO-VT-013 --- Permission and sensitive-action consistency

**Scope** - Audit manager PIN checks and role checks across catalog,
stock, void, customer credit, user administration and settings. -
Establish a consistent permission-checking approach for sensitive
operations. - Keep feature availability separate from user
authorisation. - Ensure sensitive actions record actor, timestamp and
reason where appropriate. - Do not implement a large custom role
designer unless required by the existing model.

**Acceptance criteria** - A cashier cannot perform manager-only actions
by bypassing the UI. - Sensitive actions are checked at the trusted
application/backend boundary, not only by hiding buttons. - Existing
manager and cashier workflows continue to work. - Tests cover authorised
and unauthorised attempts.

**Phase gate:** Common sales, payments, shifts and stock workflows
remain functional, with a tested universal catalogue and business
profile foundation.

------------------------------------------------------------------------

## Phase 2 --- Essential small-business operations

**Objective:** Close the most important gaps in everyday retail and
service operations before expanding specialist verticals.

### WO-VT-020 --- Partial returns, refunds and credit notes foundation

**Scope** - Support return of selected sale lines and quantities without
voiding the entire order. - Validate that returned quantity does not
exceed the quantity sold minus previous returns. - Capture return
reason, user, date/time and original sale reference. - Support refund to
an allowed payment method or customer account credit, subject to defined
rules. - Restore stock only for returnable stock items and record a
linked stock movement. - Preserve original sale and payment history; do
not edit or delete the original sale to simulate a refund. - Define
credit-note data and status independently of the future eTIMS adapter. -
Support full reversal through the same auditable return/refund mechanism
where appropriate.

**Acceptance criteria** - Partial return of one line in a multi-line
sale works. - Repeated returns cannot exceed the original sold
quantity. - Refund totals reconcile to returned quantities and original
line values. - Stock is restored exactly once where applicable. -
Service returns do not create stock. - A retry cannot create a duplicate
refund or stock movement. - Historical original sale remains unchanged
and linked to the return. - Tests cover split tender, discounts, tax,
credit sales and void/refund interactions.

**Non-goals** - No live eTIMS credit-note submission. - No
provider-specific fiscal numbering or signature logic. - No arbitrary
editing of completed sales.

### WO-VT-021 --- Stocktake and inventory reconciliation

**Scope** - Introduce stocktake sessions with start, counted quantity,
system quantity, variance and finalisation status. - Support counting by
category or selected items. - Record adjustments as stock movements with
reason, actor and stocktake reference. - Prevent a stocktake from
silently overwriting intervening sales or receipts. - Define how
stocktake counts are reconciled when stock movements occur during
counting. - Provide a review/approval step for material variances.

**Acceptance criteria** - A completed stocktake produces auditable
adjustment movements. - Stock history remains intact. - Duplicate
finalisation is prevented. - Concurrent stock movements are accounted
for or cause a controlled conflict requiring review. - Reports show
system quantity, counted quantity and variance. - Tests cover repeated
submission and movements during an open stocktake.

### WO-VT-022 --- Suppliers and purchase receiving

**Scope** - Add supplier records with contact details and active
status. - Add purchase/receiving documents with supplier, reference,
dates, lines, quantities, unit costs and status. - Support receiving
stock into inventory through stock movements. - Support partial
receiving where appropriate. - Preserve purchase cost history. - Provide
a simple supplier purchase history. - Do not build a complete
procurement or accounts-payable system.

**Acceptance criteria** - Receiving a purchase updates stock exactly
once. - Partial receipts retain outstanding quantities. - Duplicate
supplier references are handled according to a documented rule. -
Purchase cost and stock movement are traceable. - Cancelled or draft
purchases do not change stock. - Existing stock adjustment and restock
workflows continue to work.

### WO-VT-023 --- Units of measure and item variants

**Scope** - Design base unit and permitted purchase/sale conversion
rules. - Support controlled conversions such as carton to piece where
the conversion is fixed. - Support item variants such as size, colour,
capacity or model where they need distinct SKU/barcode/stock identity. -
Define whether a variant is a separate stock identity linked to a parent
product. - Preserve the current simple item workflow for businesses that
do not need variants or conversions. - Do not introduce arbitrary
floating-point quantity arithmetic. Define quantity precision and
storage explicitly.

**Acceptance criteria** - Conversion calculations are deterministic and
tested. - Stock movements use a consistent base unit. - Barcode/SKU
identifies the correct variant. - Existing items migrate with a default
base unit and unchanged stock. - Fractional quantities are supported
only where the item configuration permits them. - No existing sales or
stock history is reinterpreted.

### WO-VT-024 --- Cash movements and basic expenses

**Scope** - Record non-sale cash-in and cash-out events such as petty
cash, cash deposit, withdrawal and expense payment. - Record amount,
method, reason/category, actor, timestamp and shift where applicable. -
Distinguish cash drawer movements from bank or mobile-money movements. -
Include relevant drawer cash movements in shift reconciliation. - Keep
expenses separate from sales and refunds. - Provide a basic expense
summary without claiming full accounting profit.

**Acceptance criteria** - Cash-in and cash-out affect expected drawer
cash correctly. - Non-cash movements do not affect drawer cash. - Every
movement is auditable and cannot be silently deleted after posting. -
Shift close reconciles sales, debt collections, refunds and other drawer
movements. - Tests cover cash and non-cash scenarios.

### WO-VT-025 --- Customer and supplier operational improvements

**Scope** - Review current customer/debtor implementation. - Add
practical customer contact and reference fields where justified. -
Support customer history across sales, payments and returns. - Define
customer balance from ledger transactions. - Add supplier history and
lookup. - Keep optional customer selection for ordinary walk-in sales. -
Avoid turning this work order into CRM software.

**Acceptance criteria** - Customer history reconciles to ledger
entries. - Customer balance cannot be changed by overwriting a
snapshot. - Returns and refunds correctly affect customer balances. -
Existing customer-credit behaviour remains compatible. -
Privacy-sensitive data is not exposed to unauthorised users.

**Phase gate:** A small business can manage normal sales, returns,
inventory counts, receiving, customers and basic cash expenses without
depending on cloud services.

------------------------------------------------------------------------

## Phase 3 --- Local business server and optional LAN terminals

**Objective:** Establish a reliable shared local authority for
businesses that need more than one till.

This phase must be preceded by the Phase 0 architecture decision. Do not
assume the current cloud sync server is already a suitable local
business server.

### WO-VT-030 --- Local business server foundation

**Scope** - Implement or adapt a local business API hosted on a
designated business computer. - The server owns or coordinates access to
the authoritative business database. - Define terminal registration and
business identity checks. - Provide authenticated local API access. -
Define service startup, health checks, graceful shutdown and database
locking behaviour. - Keep the single-terminal installation path
simple. - Separate LAN API configuration from optional remote/cloud
configuration.

**Acceptance criteria** - A local client can connect to the business
server over LAN. - The server exposes only documented, authenticated
business operations. - Server restart does not corrupt the database. - A
failed connection produces a clear user-facing state. - Local trading
does not require internet. - No terminal can access another business
installation's database. - Network binding and firewall requirements are
documented.

### WO-VT-031 --- Shared transaction authority and terminal operations

**Scope** - Route multi-terminal sales, refunds, stock movements,
customer payments and shift operations through the local business
authority. - Define transaction IDs and order-number allocation
centrally for the business. - Ensure related sale, payment, stock and
ledger writes are atomic. - Add terminal identity and audit attribution
to transactions. - Define terminal registration, disablement and
replacement. - Define a controlled behaviour for a terminal losing
connection to the server.

**Acceptance criteria** - Two terminals cannot successfully sell the
same final unit when stock enforcement is enabled. - Concurrent credit
sales cannot exceed the available customer credit limit. - Duplicate
request/retry does not create duplicate sales or payments. - Order
identifiers are unique within the business. - Terminal identity is
recorded in transaction history. - Server-side validation cannot be
bypassed by renderer state.

### WO-VT-032 --- Customer ledger and stock event consistency

**Scope** - Replace full customer balance snapshots as the authoritative
financial sync mechanism with immutable or append-only ledger events. -
Preserve customer identity/profile updates separately from financial
ledger events. - Use idempotent event identifiers and unique
constraints. - Maintain a balance projection from accepted ledger
entries. - Review stock movement event ordering, duplicate handling and
reconciliation. - Define conflict handling for genuinely offline
terminals. - Retain the existing outbox where useful, but do not assume
it solves all concurrency issues.

**Acceptance criteria** - Concurrent credit sale and payment events are
not lost through last-write-wins snapshot replacement. - Duplicate
ledger events do not change the balance twice. - Rebuilding the customer
balance from ledger entries produces the same result as the stored
projection. - Stock event retries do not double-apply quantity deltas. -
Stock conflicts are visible and recoverable. - Tests simulate concurrent
terminal operations and out-of-order/retried events.

### WO-VT-033 --- Local server recovery and operational resilience

**Scope** - Define database backup and restore for the business
server. - Define recovery after server process crash, host restart and
terminal restart. - Provide health status and last successful backup
information. - Ensure backups are consistent with SQLite WAL
operation. - Define a safe procedure for server migration to replacement
hardware. - Document what is and is not possible while the server is
unavailable.

**Acceptance criteria** - Backup can be restored to a clean test
installation. - Restore preserves sales, payments, stock movements,
customer ledger and users. - A backup is never reported successful
before its completion is verified. - Recovery procedure is tested and
documented. - No automatic failover or replication is claimed unless it
is implemented and tested.

### WO-VT-034 --- Optional remote services boundary

**Scope** - Separate local LAN API configuration from remote cloud
endpoints. - Define optional remote capabilities such as off-site
backup, remote reporting and support access. - Ensure remote service
failure cannot block local sales. - Retain useful existing outbox
concepts where appropriate. - Define secure authentication and data
minimisation for any future remote sync.

**Acceptance criteria** - Local operation works with remote services
disabled. - Remote connection failure does not block checkout, refunds
or local reports. - Remote features are clearly labelled as unavailable
when not configured. - No sensitive data is sent to a remote service
without an explicit feature and documented purpose.

**Phase gate:** Single-terminal mode remains simple; multi-terminal mode
has a defined and tested local authority; remote/cloud services remain
optional.

------------------------------------------------------------------------

## Phase 4 --- Business configuration and modular extensions

**Objective:** Support multiple small-business types without making
every installation carry unnecessary complexity.

### WO-VT-040 --- Business setup wizard

**Scope** - Create first-run setup for business profile,
category/template, basic tax settings, currency, receipt details and
owner account. - Allow combined business capabilities. - Configure
terminal identity and printer basics. - Provide a safe path for existing
installations to continue without rerunning first-run setup. - Do not
require internet for initial local setup or ordinary use.

**Acceptance criteria** - Fresh installation can be configured without
demo credentials. - Existing databases are not reset by the wizard. -
Setup can resume safely after interruption. - Default configuration is
suitable for a small business and can be changed by an authorised
owner. - Business profile and capability settings persist across
restarts.

### WO-VT-041 --- Capability/module management

**Scope** - Define a registry of available capabilities and their
dependencies. - Enable or disable capabilities through authorised
business settings. - Hide irrelevant workflows without deleting their
data. - Keep permissions independent from capability state. - Validate
incompatible combinations and missing dependencies. - Provide a simple
interface suitable for a small-business owner.

**Acceptance criteria** - Disabling a capability does not delete
historical transactions. - A user cannot access a disabled capability
through direct IPC/API calls. - Enabling a capability does not silently
migrate or rewrite unrelated data. - Dependencies are validated and
explained. - Existing four vertical configurations continue to work.

### WO-VT-042 --- Electronics and repair-business extension

**Scope** - Add optional serial number/IMEI capture for applicable
products. - Add warranty duration and expiry tracking. - Link sold
serialised units to sale lines and customers where selected. - Define a
basic repair/service job record only if approved as part of this work
order. - Keep repair workflow separate from ordinary checkout while
allowing service charges to be sold through the common catalogue. - Do
not build a full repair-shop ERP.

**Acceptance criteria** - Serialised stock cannot be sold twice. -
Serial number is traceable to the relevant sale. - Warranty information
can be retrieved from the sale/customer record. - Non-serialised retail
items continue to work normally. - Service charges do not cause stock
deductions.

### WO-VT-043 --- Cyber cafe and general service-business extension

**Scope** - Support common service catalogue entries such as printing,
photocopying, scanning, binding, installation and repair. - Provide
configurable quantity/unit pricing for services. - Consider usage-based
charging only where the unit and calculation are clearly defined. -
Ensure services can be sold with or without a customer record. - Do not
introduce device monitoring or complex time tracking unless separately
approved.

**Acceptance criteria** - Service sale and receipt work without stock
quantity. - Service units and rates are clearly displayed. - Discounts
and VAT use the common pricing engine. - Reports can distinguish service
sales from physical product sales.

### WO-VT-044 --- Restaurant extension completion

**Scope** - Add table/floor configuration where needed. - Add item
modifiers and options. - Add split bills and table transfer/merge if
justified. - Define recipe/BOM stock deduction as a separate controlled
capability. - Keep kitchen/bar ticket routing. - Do not destabilise
ordinary retail checkout.

**Acceptance criteria** - Restaurant workflows remain isolated from
non-restaurant businesses. - Kitchen tickets reflect modifiers and
quantities. - Split bills reconcile to the original order total. -
Recipe deductions are traceable to ingredient stock movements. -
Concurrent table operations have a defined conflict policy.

### WO-VT-045 --- Pharmacy extension completion

**Scope** - Review current batch, FEFO and controlled-drug warning
behaviour. - Add dedicated prescription records and dosage/label
workflow only after requirements are defined. - Add fractional unit
breaking only with explicit unit and batch accounting. - Keep expiry and
controlled-item restrictions enforced at the trusted business-rule
boundary. - Do not imply regulatory compliance merely because these
features exist.

**Acceptance criteria** - Batch allocation and expiry rules remain
correct. - Prescription-restricted sales cannot bypass the required
gate. - Fractional dispensing reconciles to base stock units. - Batch
history remains auditable. - Any regulatory assumptions are documented
and reviewed before release.

### WO-VT-046 --- Salon extension completion

**Scope** - Add appointment scheduling and customer visit history if
approved. - Reuse common services, staff, commission and customer
records. - Define appointment status, cancellation and no-show
behaviour. - Avoid building a full human-resources or payroll system.

**Acceptance criteria** - Appointment booking does not create a
completed sale until checkout. - Service assignment and commission
calculations reconcile to the sale. - Existing commission reporting
remains correct. - Customer visit history is traceable.

**Phase gate:** At least the agreed first-release business
configurations work on the same common engine without forcing unrelated
modules onto every business.

------------------------------------------------------------------------

## Phase 5 --- Security, data protection and commercial operations

**Objective:** Make VersaTill safe to install, support and sell to
independent businesses.

### WO-VT-050 --- Production authentication and access control

**Scope** - Remove insecure default production credentials. - Require
owner/admin setup during installation. - Review PIN length, rate
limiting, lockout and secure hash handling. - Add individual portal
accounts and roles if the portal remains part of the product. - Add
session expiration, revocation and secure cookie settings. - Protect
local API endpoints with authentication and authorisation. - Ensure
secrets are not hard-coded or committed.

**Acceptance criteria** - No known demo/default credentials remain
active in production. - Unauthenticated sensitive API calls are
rejected. - Sensitive actions are authorised server-side. - Sessions
expire and can be revoked. - Authentication and authorisation tests
cover allowed and denied cases.

### WO-VT-051 --- Audit trail

**Scope** - Record sensitive actions such as voids, refunds, stock
adjustments, price changes, credit adjustments, user changes and shift
discrepancies. - Include actor, terminal, timestamp, action, target and
reason where applicable. - Protect audit records from ordinary user
editing/deletion. - Provide a practical owner-facing search/filter
view. - Avoid logging passwords, PINs, tokens or unnecessary personal
data.

**Acceptance criteria** - Every in-scope sensitive action produces an
audit event. - Failed or rejected operations are logged where
security/audit value justifies it. - Audit entries link to the relevant
business record. - Ordinary users cannot alter audit history.

### WO-VT-052 --- Backup and restore

**Scope** - Implement scheduled and manual backups. - Support safe
backup while SQLite WAL is active. - Provide configurable retention. -
Support encrypted backups where technically and operationally
appropriate. - Provide restore validation and a guided restore
process. - Include business data, configuration and required supporting
records. - Define whether application secrets and credentials are
excluded or separately protected.

**Acceptance criteria** - Backup integrity is checked. - Restore is
tested on a separate installation. - A restore cannot silently overwrite
the current database without confirmation and backup. - Backup status
and last successful backup are visible. - Recovery instructions are
understandable to a small-business owner.

### WO-VT-053 --- Packaging, signing and update management

**Scope** - Configure reproducible Windows packaging. - Sign installers
and update artifacts when signing credentials are available. - Define
update channels and version policy. - Verify application and database
compatibility before migration. - Back up before risky migrations. -
Provide safe failure and recovery behaviour. - Keep updates independent
from optional cloud services.

**Acceptance criteria** - Clean install and upgrade from the supported
previous version work. - Existing business data survives upgrades. -
Failed update does not leave the database unusable. - Version and
migration history are recorded. - Installation and update instructions
are documented.

### WO-VT-054 --- Production observability and support diagnostics

**Scope** - Add structured application/server logs with appropriate
redaction. - Provide health and database status diagnostics. - Add a
support bundle that excludes secrets and unnecessary customer data. -
Record sync/remote service status separately from local POS health. -
Add actionable error messages for common printer, database and network
failures.

**Acceptance criteria** - Logs can identify a failed operation without
exposing credentials or PINs. - Support bundle contents are
documented. - Local POS health is not reported as failed merely because
cloud is unavailable. - Common operational failures have documented
troubleshooting steps.

### WO-VT-055 --- Commercial release verification

**Scope** - Create a repeatable release checklist. - Test fresh
installation, upgrade, backup, restore, single-till use and LAN use. -
Test core sale, refund, credit, stock, shift and receipt workflows. -
Perform representative load and soak tests appropriate to small-business
hardware. - Visually verify screens previously marked unverified in
`PROGRESS.md`. - Document supported Windows versions and minimum
hardware. - Prepare user and administrator documentation.

**Acceptance criteria** - All release-blocking tests pass. - No
unresolved critical/high severity data-integrity or security defect
remains. - Backup/restore has been demonstrated. - Printer and terminal
support matrix is documented. - Known limitations are published rather
than hidden.

------------------------------------------------------------------------

## 6. Deferred external integrations --- architecture now, implementation later

Daraja and KRA eTIMS require processes, accounts, credentials,
provider/KRA interaction, technical onboarding and potentially
certification or approval activities outside the ordinary development
scope of the POS application.

The application must therefore not pretend that these integrations can
be completed solely by writing code.

The correct approach is to define stable integration boundaries now and
hold live integration implementation until the relevant external
prerequisites and business decision are ready.

### 6.1 WO-VT-060 --- Payment provider integration boundary (design only)

**Status:** Design now; live Daraja implementation on hold.

**Scope** - Define a provider-neutral payment initiation and
confirmation interface. - Separate payment method selection from
provider-specific transaction processing. - Define payment states such
as pending, successful, failed, cancelled, expired and reversed. -
Define provider reference, merchant reference, idempotency key and
reconciliation reference fields. - Define callback/webhook
authentication and validation requirements. - Define how a provider
confirmation becomes a recorded payment. - Define reversal/refund
boundaries without assuming every provider supports the same
operation. - Preserve manual M-Pesa reference recording until a live
provider integration is approved.

**Critical business rule** An initiated STK Push, a displayed prompt, a
user cancellation request or a timeout must not mark a sale as paid.
Payment is successful only after a trusted provider confirmation has
been validated and reconciled.

**Acceptance criteria** - Interface contract and state model are
documented. - Core checkout does not depend on Daraja libraries or
credentials. - Manual payment recording continues to work. - No live
Safaricom API calls or production credentials are introduced. -
Provider-specific adapter work remains blocked pending external
readiness.

### 6.2 WO-VT-061 --- KRA eTIMS fiscal integration boundary (design only)

**Status:** Design now; live eTIMS implementation on hold.

**Scope** - Define a fiscalisation interface separate from ordinary sale
creation. - Define fiscal document lifecycle and statuses, including
pending submission, accepted, rejected, retry required and reconciled. -
Define the relationship between internal sale, fiscal invoice, credit
note and refund. - Define storage requirements for external fiscal
identifiers, response data, QR/reference information and audit logs once
confirmed by the applicable KRA technical specification. - Define how
local sales behave during internet or KRA service unavailability,
subject to the applicable KRA rules. - Define adapter boundaries for
VSCU/OSCU or whichever supported integration route is selected after the
external process is completed. - Do not invent or hard-code fiscal
fields before the applicable technical specification and onboarding
route are confirmed.

**Acceptance criteria** - Fiscalisation boundary and lifecycle are
documented. - Ordinary sales can operate without an eTIMS adapter in
development/test mode. - The design does not claim that ordinary
receipts are KRA fiscal invoices. - No live KRA submission, signing,
certification or production fiscalisation is implemented. - Credit-note
and refund domain records can later be mapped to the confirmed fiscal
process.

### 6.3 Integration hold conditions

Live implementation work orders for Daraja and eTIMS must not start
until the owner confirms that the external prerequisites are available.

**Daraja readiness may include:** - Appropriate Safaricom
developer/business onboarding. - Required shortcode/till/paybill and
account configuration. - Sandbox and production credentials as
applicable. - Callback URL, hosting and security arrangements. -
Confirmed transaction and reconciliation requirements. - Any required
commercial or provider approvals.

**eTIMS readiness may include:** - Business/KRA onboarding and the
applicable taxpayer setup. - Confirmation of the required eTIMS route
and technical specification. - Access to the appropriate test
environment and credentials. - Any required vendor, integrator, device
or solution approval/certification process. - Confirmed invoice,
credit-note, refund and offline-operation requirements.

These are external prerequisites, not application features. Their exact
requirements must be verified with the relevant provider or KRA at the
time the integration is authorised.

### 6.4 Held implementation work orders

The following work orders are intentionally not scheduled for execution
yet:

-   **WO-VT-062 --- Daraja sandbox adapter and callback
    implementation.**
-   **WO-VT-063 --- Daraja production activation, reconciliation and
    operational monitoring.**
-   **WO-VT-064 --- eTIMS test adapter and fiscal document mapping.**
-   **WO-VT-065 --- eTIMS production activation, compliance verification
    and operational support.**

When released, each must have its own external-prerequisite checklist,
approved technical specification, test evidence, security review and
production go/no-go decision.

------------------------------------------------------------------------

## 7. Cross-cutting technical and business rules

These rules apply to every phase.

### 7.1 Financial integrity

-   Store money as integer minor units.
-   Never use floating-point values for monetary storage or
    authoritative calculations.
-   Preserve original sales and payment records.
-   Use linked refund, reversal and adjustment records rather than
    destructive edits.
-   Make payment, credit and refund operations idempotent.
-   Keep tax calculations explicit and versioned where needed.

### 7.2 Inventory integrity

-   Every stock change must have a traceable movement reason and source.
-   Do not directly overwrite stock without an auditable adjustment
    mechanism.
-   Define base units and conversions.
-   Prevent duplicate movement application.
-   Distinguish available, reserved and on-hand quantities if
    reservations are introduced.
-   Define the behaviour for negative stock explicitly.

### 7.3 Customer credit

-   Treat ledger entries as the financial source of truth.
-   Keep customer profile updates separate from credit transactions.
-   Do not use competing full-balance snapshots as the authoritative
    update mechanism.
-   Validate credit limits atomically at the transaction authority.

### 7.4 Offline operation

-   Local sales must not depend on remote cloud services.
-   Clearly distinguish local server availability, LAN availability and
    internet availability.
-   Do not claim multi-terminal offline conflict safety until tested.
-   Surface pending or unresolved operations rather than silently
    dropping them.

### 7.5 Security and privacy

-   Enforce permissions at trusted boundaries.
-   Protect credentials, PIN hashes, tokens and personal data.
-   Do not log secrets.
-   Use secure transport for traffic beyond a trusted local machine.
-   Provide access controls and audit history for sensitive operations.

### 7.6 Compatibility

-   Migrations must be incremental, repeatable where feasible and
    tested.
-   Existing receipts and historical transactions must remain readable.
-   Do not reset customer databases to make a migration pass.
-   Maintain a documented supported upgrade path.

------------------------------------------------------------------------

## 8. Recommended release milestones

  -----------------------------------------------------------------------
  Milestone               Included work           Release meaning
  ----------------------- ----------------------- -----------------------
  M0 --- Architecture     Phase 0                 Approved technical
  approved                                        direction; no product
                                                  change required

  M1 --- Core POS         Phase 1                 Universal catalogue and
  strengthened                                    maintainable common
                                                  engine

  M2 --- Small-business   Phase 2                 Returns, purchasing,
  operations                                      stocktake and cash
                                                  operations

  M3 --- Local multi-till Phase 3                 Optional LAN terminals
  capability                                      with shared local
                                                  authority

  M4 --- Configurable     Phase 4                 Business setup and
  business product                                selected vertical
                                                  extensions

  M5 --- Commercial       Phase 5                 Secure, recoverable,
  readiness                                       installable and
                                                  supportable release

  M6 --- External         Held Phase 6            Only after Daraja/eTIMS
  integrations                                    prerequisites are
                                                  confirmed
  -----------------------------------------------------------------------

A single-terminal commercial pilot may be considered after M2 and the
necessary subset of M5 security, backup and packaging work is complete.
Multi-till sales must wait for the relevant Phase 3 acceptance criteria.

------------------------------------------------------------------------

## 9. Items explicitly not approved by this roadmap

Unless separately authorised, coding agents must not:

-   Rewrite the application in another framework.
-   Replace SQLite solely because a different database is more familiar.
-   Convert VersaTill into a mandatory cloud SaaS product.
-   Implement multi-master database replication.
-   Introduce a shared multi-business cloud database.
-   Build a complete accounting, payroll or ERP module.
-   Implement live Daraja or eTIMS integrations before external
    readiness.
-   Assume eTIMS requirements or fiscal fields without the confirmed
    specification.
-   Mark an M-Pesa transaction paid based only on initiation or user
    interaction.
-   Delete or overwrite historical sales to implement returns.
-   Replace the existing stock ledger with direct quantity updates.
-   Remove existing vertical functionality while refactoring.
-   Perform broad monorepo restructuring without an approved migration
    plan.
-   Change unrelated business rules as part of a bounded work order.

------------------------------------------------------------------------

## 10. Immediate execution recommendation

The next approved work should be **WO-VT-000 --- Repository and
architecture assessment**.

Do not begin with a rewrite, a new LAN server or a large schema
migration. First verify the implementation and identify the smallest
safe sequence of changes.

After WO-VT-000, review and approve WO-VT-001. Only then proceed to
Phase 1.

The current `PROGRESS.md` should continue to record actual
implementation status. This roadmap defines intended work; it must not
be used to claim that a work order is complete until its acceptance
criteria have been verified.

The Daraja and eTIMS design boundaries may be documented during Phase 0,
but their live implementation work orders remain held until external
prerequisites are confirmed.

------------------------------------------------------------------------

## 11. Document maintenance

Update this roadmap when: - A strategic product decision changes. - An
external integration prerequisite becomes available. - A work order
reveals a material architectural constraint. - A new release milestone
is approved. - A phase is completed and its remaining work is
reprioritised.

Every completed work order should be reflected in `PROGRESS.md` with its
status, date, commit, migrations, tests and known limitations.

Keep this document as the product roadmap and work-order authority; keep
`PROGRESS.md` as the factual implementation record; keep `README.md` as
the user/developer quick-start and current usage guide.
