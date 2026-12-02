-- Pauli in the online test catalog (plan R-01). The standalone Pauli runner (answer limit
-- 1,160) exists since commit 918b4a3, so new candidate test links also assign 'pauli'.
-- DISC stays out until its statement texts and runner exist (held in
-- database/pending/, to be numbered later). Existing links and assignments are unchanged;
-- generate_hcga_recruitment_test_session_link reads this catalog for new links only.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.hcga_recruitment_test_online_catalog()
 RETURNS TABLE(module_key text, label text)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  values
    ('eq', 'EQ (Kecerdasan Emosional)'),
    ('gca', 'Tes Kemampuan Umum (Armada)'),
    ('wpi', 'Inventori Preferensi Kerja (Armada)'),
    ('sta', 'Tes Struktur Kemampuan Berpikir (Armada)'),
    ('pauli', 'Tes Pauli (Konsentrasi & Ketelitian)')
$function$;
COMMIT;
