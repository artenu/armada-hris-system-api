-- V17 Employee Master grouped report. PTKP appears only in this HCGA report,
-- never in general employee list/detail contracts.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.api_get_employee_dynamic_report(
  p_dimension text, p_group text DEFAULT NULL, p_page integer DEFAULT 1, p_page_size integer DEFAULT 50
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_result jsonb;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses laporan karyawan';
  END IF;
  IF p_dimension NOT IN ('company','department','division','position','education','gender',
      'employment','location','ptkp','status') OR p_page < 1 OR p_page_size < 1 OR p_page_size > 100 THEN
    RAISE EXCEPTION 'Filter laporan karyawan tidak valid';
  END IF;
  WITH source AS (
    SELECT d.id,d.employee_no,d.full_name,d.company,d.department,d.division,d."position",
      d.education_level,d.gender,d.employment_type,d.work_location,d.ptkp_code,d.status::text AS status,
      CASE p_dimension
        WHEN 'company' THEN coalesce(nullif(d.company,''),'Belum diisi')
        WHEN 'department' THEN coalesce(nullif(d.department,''),'Belum diisi')
        WHEN 'division' THEN coalesce(nullif(d.division,''),'Belum diisi')
        WHEN 'position' THEN coalesce(nullif(d."position",''),'Belum diisi')
        WHEN 'education' THEN coalesce(nullif(d.education_level,''),'Belum diisi')
        WHEN 'gender' THEN CASE d.gender WHEN 'male' THEN 'Laki-laki' WHEN 'female' THEN 'Perempuan' ELSE 'Belum diisi' END
        WHEN 'employment' THEN coalesce(nullif(d.employment_type,''),'Belum diisi')
        WHEN 'location' THEN coalesce(nullif(d.work_location,''),'Belum diisi')
        WHEN 'ptkp' THEN coalesce(nullif(d.ptkp_code,''),'Belum diisi')
        WHEN 'status' THEN CASE d.status::text WHEN 'active' THEN 'Aktif' WHEN 'inactive' THEN 'Nonaktif' ELSE 'Cuti' END
      END AS group_label
    FROM public.employee_directory d
  )
  SELECT jsonb_build_object(
    'dimension',p_dimension,
    'groups',coalesce((SELECT jsonb_agg(jsonb_build_object('label',g.group_label,'count',g.n)
      ORDER BY g.n DESC,g.group_label) FROM (SELECT group_label,count(*)::integer AS n FROM source GROUP BY group_label) g),'[]'::jsonb),
    'total',(SELECT count(*)::integer FROM source WHERE p_group IS NULL OR group_label=p_group),
    'page',p_page,'page_size',p_page_size,
    'items',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.employee_no,x.id)
      FROM (SELECT id,employee_no,full_name,company,department,division,"position",education_level,
        gender,employment_type,work_location,ptkp_code,status
        FROM source WHERE p_group IS NULL OR group_label=p_group
        ORDER BY employee_no,id LIMIT p_page_size OFFSET (p_page-1)*p_page_size) x),'[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END $function$;
REVOKE ALL ON FUNCTION public.api_get_employee_dynamic_report(text,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_get_employee_dynamic_report(text,text,integer,integer) TO armada_app_dev;
COMMIT;
