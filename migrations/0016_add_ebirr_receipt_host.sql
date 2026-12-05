-- eBirr receipt links live on receipt.ebirr.com. Add the host to the existing
-- settings row without duplicating it when this migration is re-run.
UPDATE deposit_checker_settings
SET allowed_receipt_hosts = CASE
      WHEN trim(allowed_receipt_hosts) = '' THEN 'receipt.ebirr.com'
      WHEN instr(',' || allowed_receipt_hosts || ',', ',receipt.ebirr.com,') > 0 THEN allowed_receipt_hosts
      ELSE allowed_receipt_hosts || ',receipt.ebirr.com'
    END,
    updated_at = CURRENT_TIMESTAMP
WHERE id = 1;
