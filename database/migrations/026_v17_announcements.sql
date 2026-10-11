-- V17 "Pengumuman": EXECUTE on the audited V17 functions only. Visibility,
-- targeting, numbering and the HCGA/Super Admin publishing rule stay in SQL;
-- attachments live in the announcement-files bucket behind Node signed links.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.get_my_announcements(), public.mark_announcement_read(uuid),
  public.next_announcement_document_no(text),
  public.create_announcement_v3(text,text,text,text,uuid,boolean,timestamptz,timestamptz,text,text,text,text) TO armada_app_dev;
COMMIT;
