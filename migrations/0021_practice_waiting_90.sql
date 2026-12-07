-- Practice tables shared one long five-minute window, so an unjoined table kept a stake
-- locked on screen far longer than the standard lobby. Practice tables now use the same
-- 90-second window as every other public room: the table resets and can be bet on again
-- at 1:30. Only fields we own are rewritten; other staff choices are preserved.
UPDATE practice_bot_settings
SET settings_json = json_set(settings_json, '$.waitingSeconds', 90),
    updated_at = CURRENT_TIMESTAMP
WHERE singleton = 1;
