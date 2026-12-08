-- Ludo engine update: 90-second waiting rooms and 2-second bot actions.
-- Recycled tables keep the visible 1:30 countdown without rebuilding rooms,
-- so the shorter window no longer multiplies Durable Object writes.
UPDATE practice_bot_settings
SET settings_json = json_set(
      settings_json,
      '$.waitingSeconds', 90,
      '$.turnDelayMinMs', 2000,
      '$.turnDelayMaxMs', 2000
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE singleton = 1;
