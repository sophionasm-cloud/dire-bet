-- The Workers Free plan allows 100,000 Durable Object rows written per day.
-- Recreating house tables every 90 seconds exhausted that budget and blocked
-- every Durable Object on the account. Let house tables stay open for five
-- minutes so the lobby stays populated without burning the daily write quota.
UPDATE practice_bot_settings
SET settings_json = json_set(settings_json, '$.waitingSeconds', 300),
    updated_at = CURRENT_TIMESTAMP
WHERE singleton = 1;
