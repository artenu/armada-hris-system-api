-- Supabase V21/V22 (2026-10-06/07): DISC and Pauli recruitment test modules.
-- Widens the module check and replaces the online catalog and scoring function
-- with the Supabase versions. Both functions were unchanged in the standalone
-- baseline, so this is the exact Supabase change; existing grants are kept.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

ALTER TABLE public.hcga_recruitment_test_assignments
 DROP CONSTRAINT hcga_recruitment_test_assignments_module_key_check;
ALTER TABLE public.hcga_recruitment_test_assignments ADD CONSTRAINT hcga_recruitment_test_assignments_module_key_check CHECK ((module_key = ANY (ARRAY['eq'::text, 'gca'::text, 'wpi'::text, 'sta'::text, 'disc'::text, 'pauli'::text])));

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

CREATE OR REPLACE FUNCTION public.score_hcga_recruitment_test(p_module_key text, p_answers jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_eq jsonb := '[
    {"id":1,"domain":"SA","reverse":false},{"id":2,"domain":"SM","reverse":true},{"id":3,"domain":"SM","reverse":false},
    {"id":4,"domain":"EM","reverse":true},{"id":5,"domain":"MOT","reverse":false},{"id":6,"domain":"EM","reverse":true},
    {"id":7,"domain":"EM","reverse":false},{"id":8,"domain":"EM","reverse":true},{"id":9,"domain":"SA","reverse":false},
    {"id":10,"domain":"SM","reverse":true},{"id":11,"domain":"EM","reverse":false},{"id":12,"domain":"SA","reverse":true},
    {"id":13,"domain":"EM","reverse":false},{"id":14,"domain":"SA","reverse":true},{"id":15,"domain":"SS","reverse":false},
    {"id":16,"domain":"SA","reverse":true},{"id":17,"domain":"SS","reverse":false},{"id":18,"domain":"SS","reverse":true},
    {"id":19,"domain":"SS","reverse":false},{"id":20,"domain":"SA","reverse":true},{"id":21,"domain":"SM","reverse":false},
    {"id":22,"domain":"SM","reverse":true},{"id":23,"domain":"SS","reverse":false},{"id":24,"domain":"MOT","reverse":true},
    {"id":25,"domain":"SA","reverse":false},{"id":26,"domain":"MOT","reverse":true},{"id":27,"domain":"SS","reverse":false},
    {"id":28,"domain":"SS","reverse":true},{"id":29,"domain":"EM","reverse":false},{"id":30,"domain":"MOT","reverse":true},
    {"id":31,"domain":"MOT","reverse":false},{"id":32,"domain":"MOT","reverse":true},{"id":33,"domain":"SM","reverse":false},
    {"id":34,"domain":"EM","reverse":true},{"id":35,"domain":"SS","reverse":false},{"id":36,"domain":"SM","reverse":true},
    {"id":37,"domain":"MOT","reverse":false},{"id":38,"domain":"SA","reverse":true},{"id":39,"domain":"SM","reverse":false},
    {"id":40,"domain":"MOT","reverse":true}
  ]'::jsonb;
  v_eq_domain_label jsonb := '{"SA":"Kesadaran Diri","SM":"Manajemen Diri","MOT":"Motivasi Diri","EM":"Empati","SS":"Keterampilan Sosial"}'::jsonb;
  v_eq_domain_order text[] := array['SA','SM','MOT','EM','SS'];

  v_gca jsonb := '[
    {"id":1,"cat":"V","ans":1},{"id":2,"cat":"V","ans":1},{"id":3,"cat":"V","ans":0},{"id":4,"cat":"V","ans":1},
    {"id":5,"cat":"V","ans":2},{"id":6,"cat":"V","ans":0},{"id":7,"cat":"V","ans":0},{"id":8,"cat":"N","ans":1},
    {"id":9,"cat":"N","ans":1},{"id":10,"cat":"N","ans":1},{"id":11,"cat":"N","ans":2},{"id":12,"cat":"N","ans":2},
    {"id":13,"cat":"N","ans":2},{"id":14,"cat":"N","ans":2},{"id":15,"cat":"L","ans":1},{"id":16,"cat":"L","ans":2},
    {"id":17,"cat":"L","ans":2},{"id":18,"cat":"L","ans":1},{"id":19,"cat":"L","ans":2},{"id":20,"cat":"L","ans":1},
    {"id":21,"cat":"L","ans":2}
  ]'::jsonb;
  v_gca_cat_label jsonb := '{"V":"Verbal","N":"Numerik","L":"Logika"}'::jsonb;
  v_gca_cat_order text[] := array['V','N','L'];

  v_wpi jsonb := '[
    {"id":1,"a":"ORD","b":"KEC"},{"id":2,"a":"INI","b":"TIM"},{"id":3,"a":"SOS","b":"STB"},{"id":4,"a":"PAT","b":"HSL"},
    {"id":5,"a":"ORD","b":"SOS"},{"id":6,"a":"TIM","b":"INI"},{"id":7,"a":"KEC","b":"PAT"},{"id":8,"a":"STB","b":"HSL"},
    {"id":9,"a":"SOS","b":"ORD"},{"id":10,"a":"INI","b":"STB"},{"id":11,"a":"HSL","b":"TIM"},{"id":12,"a":"PAT","b":"KEC"},
    {"id":13,"a":"ORD","b":"INI"},{"id":14,"a":"STB","b":"SOS"},{"id":15,"a":"HSL","b":"PAT"},{"id":16,"a":"TIM","b":"KEC"}
  ]'::jsonb;
  v_wpi_dim_label jsonb := '{"ORD":"Orientasi Detail","INI":"Inisiatif/Memimpin","TIM":"Kerja Sama Tim","KEC":"Kecepatan Kerja","STB":"Stabilitas di Bawah Tekanan","SOS":"Sosialisasi","PAT":"Kepatuhan Prosedur","HSL":"Orientasi Hasil"}'::jsonb;
  v_wpi_dim_order text[] := array['ORD','INI','TIM','KEC','STB','SOS','PAT','HSL'];

  v_sta jsonb := '[
    {"key":"ANL","label":"Analogi Verbal","items":[{"id":1,"ans":1},{"id":2,"ans":0},{"id":3,"ans":1},{"id":4,"ans":1},{"id":5,"ans":1},{"id":6,"ans":1}]},
    {"key":"NUM","label":"Deret Angka","items":[{"id":1,"ans":2},{"id":2,"ans":2},{"id":3,"ans":2},{"id":4,"ans":2},{"id":5,"ans":1},{"id":6,"ans":1}]},
    {"key":"KLS","label":"Klasifikasi Kata","items":[{"id":1,"ans":2},{"id":2,"ans":3},{"id":3,"ans":2},{"id":4,"ans":3},{"id":5,"ans":2},{"id":6,"ans":2}]}
  ]'::jsonb;

  -- DISC: 24 pernyataan, 6/dimensi -- id & dim HARUS sama persis dengan
  -- DISC_ITEMS di app/testModuleContent.ts (frontend tidak mengirim dim,
  -- hanya jawaban 1-5 per id -- dim dipetakan di server, bukan di browser).
  v_disc jsonb := '[
    {"id":1,"dim":"D"},{"id":2,"dim":"D"},{"id":3,"dim":"D"},{"id":4,"dim":"D"},{"id":5,"dim":"D"},{"id":6,"dim":"D"},
    {"id":7,"dim":"I"},{"id":8,"dim":"I"},{"id":9,"dim":"I"},{"id":10,"dim":"I"},{"id":11,"dim":"I"},{"id":12,"dim":"I"},
    {"id":13,"dim":"S"},{"id":14,"dim":"S"},{"id":15,"dim":"S"},{"id":16,"dim":"S"},{"id":17,"dim":"S"},{"id":18,"dim":"S"},
    {"id":19,"dim":"C"},{"id":20,"dim":"C"},{"id":21,"dim":"C"},{"id":22,"dim":"C"},{"id":23,"dim":"C"},{"id":24,"dim":"C"}
  ]'::jsonb;
  v_disc_dim_label jsonb := '{"D":"D — Dominance","I":"I — Influence","S":"S — Steadiness","C":"C — Conscientiousness"}'::jsonb;
  v_disc_dim_order text[] := array['D','I','S','C'];

  -- Pauli: basis 35 angka + rumus baris -- HARUS SAMA PERSIS dengan
  -- PAULI_BASE/pauliRows() di app/testModuleContent.ts (lihat catatan
  -- fidelitas di atas). Array Postgres 1-indexed -> dipetakan dengan +1.
  v_pauli_base int[] := array[3,8,6,2,9,4,7,1,5,8,3,6,2,9,4,7,5,8,1,3,6,9,2,4,7,5,3,8,6,1,9,4,2,7,5];
  v_pauli_base_len int := 35;
  v_pauli_rows int := 40;
  v_pauli_pairs_per_row int := 29; -- 30 kolom -> 29 pasangan bersebelahan per baris
  v_pauli_total int := 1160; -- 40 x 29

  r jsonb; sub jsonb; item jsonb;
  d text; v_key text; v_val text;
  v_total numeric; v_count int; v_scored numeric;
  v_dom_sum jsonb; v_dom_count jsonb; v_avg numeric; v_dscore int;
  v_domains jsonb := '[]'::jsonb;
  v_overall int;
  v_correct int; v_total_count int;
  v_cat_correct jsonb; v_cat_total jsonb;
  v_chosen jsonb; v_appear jsonb;
  v_sub_correct int; v_sub_total int;
  v_dominant jsonb; v_best_score int;
  v_disc_answered int;
  v_pr int; v_pc int; v_c1 int; v_c2 int; v_expected int;
  v_pauli_correct int; v_pauli_attempted int; v_pauli_accuracy int; v_pauli_productivity int;
begin
  if p_module_key = 'eq' then
    v_total := 0; v_count := 0; v_dom_sum := '{}'::jsonb; v_dom_count := '{}'::jsonb;
    foreach d in array v_eq_domain_order loop
      v_dom_sum := jsonb_set(v_dom_sum, array[d], '0'::jsonb);
      v_dom_count := jsonb_set(v_dom_count, array[d], '0'::jsonb);
    end loop;
    for r in select * from jsonb_array_elements(v_eq) loop
      v_key := 'eq-' || (r->>'id');
      v_val := p_answers ->> v_key;
      if v_val is null then continue; end if;
      if (r->>'reverse')::boolean then v_scored := 6 - v_val::numeric; else v_scored := v_val::numeric; end if;
      v_total := v_total + v_scored; v_count := v_count + 1;
      d := r->>'domain';
      v_dom_sum := jsonb_set(v_dom_sum, array[d], to_jsonb((v_dom_sum->>d)::numeric + v_scored));
      v_dom_count := jsonb_set(v_dom_count, array[d], to_jsonb((v_dom_count->>d)::int + 1));
    end loop;
    v_overall := case when v_count > 0 then round((v_total / v_count / 5) * 100) else 0 end;
    foreach d in array v_eq_domain_order loop
      v_avg := case when (v_dom_count->>d)::int > 0 then (v_dom_sum->>d)::numeric / (v_dom_count->>d)::int else 0 end;
      v_dscore := round((v_avg / 5) * 100);
      v_domains := v_domains || jsonb_build_object('key', d, 'label', v_eq_domain_label->>d, 'score', v_dscore);
    end loop;
    return jsonb_build_object('overall', v_overall, 'domains', v_domains);

  elsif p_module_key = 'gca' then
    v_correct := 0; v_total_count := 0; v_cat_correct := '{}'::jsonb; v_cat_total := '{}'::jsonb;
    foreach d in array v_gca_cat_order loop
      v_cat_correct := jsonb_set(v_cat_correct, array[d], '0'::jsonb);
      v_cat_total := jsonb_set(v_cat_total, array[d], '0'::jsonb);
    end loop;
    for r in select * from jsonb_array_elements(v_gca) loop
      v_total_count := v_total_count + 1;
      d := r->>'cat';
      v_cat_total := jsonb_set(v_cat_total, array[d], to_jsonb((v_cat_total->>d)::int + 1));
      v_val := p_answers ->> ('gca-' || (r->>'id'));
      if v_val is not null and v_val::int = (r->>'ans')::int then
        v_correct := v_correct + 1;
        v_cat_correct := jsonb_set(v_cat_correct, array[d], to_jsonb((v_cat_correct->>d)::int + 1));
      end if;
    end loop;
    v_overall := case when v_total_count > 0 then round((v_correct::numeric / v_total_count) * 100) else 0 end;
    foreach d in array v_gca_cat_order loop
      v_dscore := case when (v_cat_total->>d)::int > 0 then round(((v_cat_correct->>d)::numeric / (v_cat_total->>d)::int) * 100) else 0 end;
      v_domains := v_domains || jsonb_build_object('key', d, 'label', v_gca_cat_label->>d, 'score', v_dscore);
    end loop;
    return jsonb_build_object('overall', v_overall, 'domains', v_domains);

  elsif p_module_key = 'wpi' then
    v_chosen := '{}'::jsonb; v_appear := '{}'::jsonb;
    foreach d in array v_wpi_dim_order loop
      v_chosen := jsonb_set(v_chosen, array[d], '0'::jsonb);
      v_appear := jsonb_set(v_appear, array[d], '0'::jsonb);
    end loop;
    for r in select * from jsonb_array_elements(v_wpi) loop
      v_appear := jsonb_set(v_appear, array[r->>'a'], to_jsonb((v_appear->>(r->>'a'))::int + 1));
      v_appear := jsonb_set(v_appear, array[r->>'b'], to_jsonb((v_appear->>(r->>'b'))::int + 1));
      v_val := p_answers ->> ('wpi-' || (r->>'id'));
      if v_val = 'a' then
        v_chosen := jsonb_set(v_chosen, array[r->>'a'], to_jsonb((v_chosen->>(r->>'a'))::int + 1));
      elsif v_val = 'b' then
        v_chosen := jsonb_set(v_chosen, array[r->>'b'], to_jsonb((v_chosen->>(r->>'b'))::int + 1));
      end if;
    end loop;
    v_best_score := -1;
    foreach d in array v_wpi_dim_order loop
      v_dscore := case when (v_appear->>d)::int > 0 then round(((v_chosen->>d)::numeric / (v_appear->>d)::int) * 100) else 0 end;
      v_domains := v_domains || jsonb_build_object('key', d, 'label', v_wpi_dim_label->>d, 'score', v_dscore);
      if v_dscore > v_best_score then
        v_best_score := v_dscore;
        v_dominant := jsonb_build_object('key', d, 'label', v_wpi_dim_label->>d, 'score', v_dscore);
      end if;
    end loop;
    return jsonb_build_object('ipsative', true, 'dominant', v_dominant, 'domains', v_domains);

  elsif p_module_key = 'sta' then
    v_correct := 0; v_total_count := 0;
    for sub in select * from jsonb_array_elements(v_sta) loop
      v_sub_correct := 0; v_sub_total := 0;
      for item in select * from jsonb_array_elements(sub->'items') loop
        v_sub_total := v_sub_total + 1; v_total_count := v_total_count + 1;
        v_val := p_answers ->> ('sta-' || (sub->>'key') || '-' || (item->>'id'));
        if v_val is not null and v_val::int = (item->>'ans')::int then
          v_sub_correct := v_sub_correct + 1; v_correct := v_correct + 1;
        end if;
      end loop;
      v_domains := v_domains || jsonb_build_object(
        'key', sub->>'key', 'label', sub->>'label',
        'score', case when v_sub_total > 0 then round((v_sub_correct::numeric / v_sub_total) * 100) else 0 end
      );
    end loop;
    v_overall := case when v_total_count > 0 then round((v_correct::numeric / v_total_count) * 100) else 0 end;
    return jsonb_build_object('overall', v_overall, 'domains', v_domains);

  elsif p_module_key = 'disc' then
    v_disc_answered := 0;
    for r in select * from jsonb_array_elements(v_disc) loop
      if (p_answers ->> ('disc-' || (r->>'id'))) is not null then
        v_disc_answered := v_disc_answered + 1;
      end if;
    end loop;
    if v_disc_answered < jsonb_array_length(v_disc) then
      raise exception 'Seluruh 24 pernyataan DISC harus dijawab sebelum hasil dapat dihitung (baru % dari % terjawab).', v_disc_answered, jsonb_array_length(v_disc);
    end if;

    v_dom_sum := '{}'::jsonb; v_dom_count := '{}'::jsonb;
    foreach d in array v_disc_dim_order loop
      v_dom_sum := jsonb_set(v_dom_sum, array[d], '0'::jsonb);
      v_dom_count := jsonb_set(v_dom_count, array[d], '0'::jsonb);
    end loop;
    for r in select * from jsonb_array_elements(v_disc) loop
      v_val := p_answers ->> ('disc-' || (r->>'id'));
      d := r->>'dim';
      v_dom_sum := jsonb_set(v_dom_sum, array[d], to_jsonb((v_dom_sum->>d)::numeric + v_val::numeric));
      v_dom_count := jsonb_set(v_dom_count, array[d], to_jsonb((v_dom_count->>d)::int + 1));
    end loop;
    foreach d in array v_disc_dim_order loop
      v_avg := (v_dom_sum->>d)::numeric / (v_dom_count->>d)::int;
      v_dscore := round(((v_avg - 1) / 4) * 100);
      v_domains := v_domains || jsonb_build_object('key', d, 'label', v_disc_dim_label->>d, 'score', v_dscore);
    end loop;
    return jsonb_build_object('disc', true, 'version', 'DISC-v1', 'domains', v_domains);

  elsif p_module_key = 'pauli' then
    v_pauli_correct := 0; v_pauli_attempted := 0;
    for v_pr in 0..(v_pauli_rows - 1) loop
      for v_pc in 0..(v_pauli_pairs_per_row - 1) loop
        v_key := 'pauli-' || v_pr || '-' || v_pc;
        v_val := p_answers ->> v_key;
        if v_val is not null and v_val ~ '^[0-9]+$' then
          v_c1 := v_pauli_base[((v_pr * 7 + v_pc * 3 + v_pc) % v_pauli_base_len) + 1];
          v_c2 := v_pauli_base[((v_pr * 7 + (v_pc + 1) * 3 + (v_pc + 1)) % v_pauli_base_len) + 1];
          v_expected := (v_c1 + v_c2) % 10;
          v_pauli_attempted := v_pauli_attempted + 1;
          if v_val::int = v_expected then
            v_pauli_correct := v_pauli_correct + 1;
          end if;
        end if;
      end loop;
    end loop;
    v_pauli_accuracy := case when v_pauli_attempted > 0 then round((v_pauli_correct::numeric / v_pauli_attempted) * 100) else 0 end;
    v_pauli_productivity := round((v_pauli_attempted::numeric / v_pauli_total) * 100);
    v_domains := jsonb_build_array(
      jsonb_build_object('key', 'akurasi', 'label', 'Akurasi (Benar/Dikerjakan)', 'score', v_pauli_accuracy),
      jsonb_build_object('key', 'produktivitas', 'label', 'Produktivitas (Dikerjakan/Total Soal)', 'score', v_pauli_productivity)
    );
    return jsonb_build_object('overall', v_pauli_accuracy, 'domains', v_domains, 'version', 'PAULI-v1');

  else
    raise exception 'Modul test tidak dikenali: %', p_module_key;
  end if;
end;
$function$;
COMMIT;
