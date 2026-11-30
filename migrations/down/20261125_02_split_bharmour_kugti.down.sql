-- Best-effort revert: merges back into the old combined name. Any listings/jobs that were
-- recorded against the separate "Kugti" destination while split would need manual re-tagging.
DELETE FROM discovery_places WHERE name = 'Kugti';
UPDATE discovery_places SET name = 'Bharmour - Kugti Region' WHERE name = 'Bharmour';
