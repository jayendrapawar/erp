-- detect: select exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'receipt_messages' and column_name = 'orderId') as present
--
-- Bills on WhatsApp from the office PC (owner, 14 Dec 2026). Biller → Receipts → WhatsApp →
-- "Send from office WhatsApp" queues each ticked bill for the office PC's linked WhatsApp
-- (tools/whatsapp-sender, lib/payments/whatsapp.ts), which sends the bill's PDF with a short text.
-- The same outbox as receipts, so the PC needs nothing new to be woken or to report back.
--
-- receipt_messages
--   "paymentId"  may be empty now: a bill message has an order instead
--   "orderId"    new: the bill (orders.id) for kind 'bill'
--   kind         may also be 'bill' (WhatsApp only)
--   one queued message per bill (pressing twice queues it once)
--
-- No existing row changes; every existing row (receipt / correction with a payment) passes the new
-- check. Rollback: 0041_bill_whatsapp.down.sql.

ALTER TABLE receipt_messages ALTER COLUMN "paymentId" DROP NOT NULL;
ALTER TABLE receipt_messages ADD COLUMN "orderId" integer REFERENCES orders(id) ON DELETE RESTRICT;
ALTER TABLE receipt_messages DROP CONSTRAINT receipt_messages_kind_check;
ALTER TABLE receipt_messages ADD CONSTRAINT receipt_messages_kind_check CHECK (kind IN ('receipt', 'correction', 'bill'));
ALTER TABLE receipt_messages ADD CONSTRAINT receipt_messages_subject_check CHECK (CASE
  WHEN kind = 'bill' THEN "orderId" IS NOT NULL AND "paymentId" IS NULL AND channel = 'whatsapp'
  ELSE "paymentId" IS NOT NULL AND "orderId" IS NULL END);
CREATE UNIQUE INDEX receipt_messages_bill_queued ON receipt_messages ("orderId") WHERE kind = 'bill' AND status = 'queued';
