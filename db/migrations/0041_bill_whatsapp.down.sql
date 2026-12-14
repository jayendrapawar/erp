-- Rollback of 0041_bill_whatsapp.sql. Fails while bill messages exist (they have no payment):
-- delete them first (DELETE FROM receipt_messages WHERE kind = 'bill') if they are not needed.
DROP INDEX IF EXISTS receipt_messages_bill_queued;
ALTER TABLE receipt_messages DROP CONSTRAINT receipt_messages_subject_check;
ALTER TABLE receipt_messages DROP CONSTRAINT receipt_messages_kind_check;
ALTER TABLE receipt_messages ADD CONSTRAINT receipt_messages_kind_check CHECK (kind IN ('receipt', 'correction'));
ALTER TABLE receipt_messages DROP COLUMN "orderId";
ALTER TABLE receipt_messages ALTER COLUMN "paymentId" SET NOT NULL;
