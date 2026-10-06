import { createCaller } from '../../shared/domain.js'

export const queries = {
  workWorkspace: 'SELECT public.get_hcga_work_workspace() AS result',
  employeeOptions: "SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.full_name),'[]'::jsonb) AS result FROM public.list_hcga_employee_options() x",
  saveWorkInstruction: 'SELECT public.save_hcga_work_instruction(p_id=>$1::uuid,p_instruction_date=>$2::date,p_instruction_text=>$3::text,p_priority=>$4::text,p_pic_employee_id=>$5::uuid,p_target_date=>$6::date,p_instructed_by_employee_id=>$7::uuid) AS result',
  addWorkStatus: 'SELECT public.add_hcga_work_status($1::uuid,$2::text,$3::date,$4::text) AS result',
  deleteWorkInstruction: 'SELECT public.delete_hcga_work_instruction($1::uuid) AS result',
  handoverWorkspace: 'SELECT public.get_hcga_handover_notes_workspace() AS result',
  myHandoverWorkspace: 'SELECT public.get_my_handover_notes_workspace() AS result',
  saveHandoverDraft: 'SELECT public.save_handover_note_draft($1::uuid,$2::text,$3::date,$4::uuid,$5::text,$6::text,$7::uuid,$8::text,$9::text,$10::jsonb) AS result',
  finalizeHandover: 'SELECT public.finalize_handover_note($1::uuid) AS result',
  cancelHandover: 'SELECT public.cancel_handover_note($1::uuid,$2::text) AS result',
  deleteHandover: 'SELECT public.delete_handover_note($1::uuid) AS result'
}

export const call = createCaller(queries)
