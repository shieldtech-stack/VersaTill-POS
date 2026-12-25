import type Database from 'better-sqlite3';
import { uuidv7 } from './database';

export type OutboxAggregate = 'ORDER' | 'STOCK_MOVEMENT' | 'CUSTOMER' | 'CUSTOMER_LEDGER' | 'USER' | 'CATALOG_ITEM' | 'CATEGORY';

export interface CustomerLedgerEventPayload {
  id: string;
  customer_id: string;
  customer_name?: string | null;
  entry_type: string;
  amount_minor: number;
  reference_id?: string | null;
  reference_code?: string | null;
  payment_method?: string | null;
  shift_id?: string | null;
  user_id: string;
  notes?: string | null;
  created_at: string;
}

/**
 * Queues one append-only customer ledger entry (WO-VT-032).
 * The ledger entry id is the idempotency key on the cloud side.
 */
export function enqueueCustomerLedgerEvent(db: Database.Database, entry: CustomerLedgerEventPayload): void {
  enqueueOutbox(db, 'CUSTOMER_LEDGER', entry.customer_id, 'INSERT', entry);
}

/**
 * Adds an event to the sync outbox. Call this inside the same SQLite
 * transaction as the business write so the event and the data commit together.
 */
export function enqueueOutbox(
  db: Database.Database,
  aggregateType: OutboxAggregate,
  aggregateId: string,
  operation: 'INSERT' | 'UPDATE',
  payload: unknown
): void {
  db.prepare(
    `INSERT INTO sync_outbox (event_id, aggregate_type, aggregate_id, operation, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(uuidv7(), aggregateType, aggregateId, operation, JSON.stringify(payload), new Date().toISOString());
}
