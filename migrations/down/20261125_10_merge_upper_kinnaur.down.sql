-- Best-effort revert: recreates the place row. The listings that were merged into
-- Kalpa/Sangla cannot be un-merged (which ones came from "Upper Kinnaur" isn't recoverable).
INSERT INTO discovery_places (name, district) VALUES ('Upper Kinnaur', 'Kinnaur')
ON CONFLICT (name) DO NOTHING;
