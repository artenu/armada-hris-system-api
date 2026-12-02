-- HELD — NOT IN database/migrations. Number 040 is now taken by 040_recruitment_pauli_catalog.sql
-- (Pauli only). Move this file into database/migrations/ under the next free number only together
-- with the standalone DISC test runner and the DISC statement texts. Adds DISC (and Pauli) to the
-- online catalog, so every new candidate test link assigns them (Supabase V21/V22 catalog change).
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
    ('disc', 'Profil Gaya Kerja (DISC - Internal)'),
    ('pauli', 'Tes Pauli (Konsentrasi & Ketelitian)')
$function$;
COMMIT;
