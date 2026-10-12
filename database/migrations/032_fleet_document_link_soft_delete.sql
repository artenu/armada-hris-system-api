-- Phase 5.3: a soft-deleted fleet asset document must not be openable.
-- delete_fleet_asset_document() only sets deleted_at and the list hides the
-- row, but the link lookup from 009 still resolved it, so a fleet viewer who
-- kept the document id could open the file after deletion. The object itself
-- stays in storage, as in V17.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.p3_fleet_document_file(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT public.fleet_can_view() THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 SELECT jsonb_build_object('file_path',d.file_path,'file_name',d.file_name) INTO result
 FROM public.fleet_asset_documents d WHERE d.id=p_id AND d.file_path IS NOT NULL AND d.deleted_at IS NULL;
 IF result IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN result;
END $$;

COMMIT;
