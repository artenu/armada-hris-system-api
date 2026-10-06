import { createCaller } from '../../shared/domain.js'

export const queries = {
  myWorkspace: 'SELECT public.get_my_training_workspace() AS result',
  workspace: 'SELECT public.get_training_workspace() AS result',
  detail: 'SELECT public.get_training_session_detail($1::uuid) AS result',
  saveSession: 'SELECT public.save_training_session($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::date,$7::time,$8::time,$9::text,$10::text,$11::text,$12::text) AS result',
  deleteSession: 'SELECT public.delete_training_session($1::uuid) AS result',
  employeeOptions: "SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.full_name),'[]'::jsonb) AS result FROM public.list_training_employee_options() x",
  addParticipants: 'SELECT public.add_training_participants($1::uuid,$2::uuid[]) AS result',
  removeParticipant: 'SELECT public.remove_training_participant($1::uuid) AS result',
  attendance: 'SELECT public.update_training_attendance($1::uuid,$2::text) AS result',
  recordMaterial: 'SELECT public.record_training_material($1::uuid,$2::text,$3::text,$4::text,$5::bigint) AS result',
  materialFile: 'SELECT public.p2_training_material_file($1::uuid) AS result',
  deleteMaterial: 'SELECT public.delete_training_material($1::uuid) AS result',
  visibility: 'SELECT public.toggle_training_material_visibility($1::uuid,$2::boolean) AS result'
}

export const call = createCaller(queries)
