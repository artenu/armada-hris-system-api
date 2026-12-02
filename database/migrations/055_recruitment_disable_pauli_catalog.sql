-- Turn DISC/Pauli off for new candidate test links (owner decision 2026-12-02).
-- The new frontend has no DISC/Pauli runner, so a link that assigns 'pauli' would leave
-- the candidate with a test they cannot take. 040 added Pauli to the online catalog; this
-- restores the catalog to the four baseline modules (eq, gca, wpi, sta), verbatim from
-- the baseline definition. 040 is kept unchanged so recorded migration hashes stay valid.
-- Nothing is deleted: DISC/Pauli tables, scoring, existing links, assignments and results
-- are untouched; generate_hcga_recruitment_test_session_link reads this catalog for new
-- links only. Re-enable later with a new migration released together with the runner
-- (DISC remains held in database/pending/).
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
    ('sta', 'Tes Struktur Kemampuan Berpikir (Armada)')
$function$;
COMMIT;
