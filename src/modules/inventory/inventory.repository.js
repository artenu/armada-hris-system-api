import { createCaller } from '../../shared/domain.js'

export const queries = {
  workspace: 'SELECT public.get_my_inventory_workspace() AS result',
  register: 'SELECT public.hcga_register_inventory_asset($1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::uuid) AS result',
  update: 'SELECT public.hcga_update_inventory_asset(p_asset_id=>$1::uuid,p_item_type=>$2::text,p_item_type_other=>$3::text,p_item_name=>$4::text,p_brand=>$5::text,p_model=>$6::text,p_serial_number=>$7::text,p_specification=>$8::text,p_condition=>$9::text,p_dxdiag_text=>$10::text) AS result',
  delete: 'SELECT public.hcga_delete_inventory_asset($1::uuid) AS result',
  assign: 'SELECT public.hcga_assign_inventory_asset($1::uuid,$2::uuid) AS result',
  cancelAssignment: 'SELECT public.hcga_cancel_inventory_assignment($1::uuid) AS result',
  createAssign: 'SELECT public.hcga_create_and_assign_inventory_asset(p_employee_id=>$1::uuid,p_item_type=>$2::text,p_item_type_other=>$3::text,p_item_name=>$4::text,p_brand=>$5::text,p_model=>$6::text,p_serial_number=>$7::text,p_specification=>$8::text,p_condition=>$9::text,p_dxdiag_text=>$10::text) AS result',
  receipt: 'SELECT public.issue_employee_inventory_receipt($1::uuid) AS result',
  return: 'SELECT public.hcga_process_inventory_return($1::uuid,$2::text,$3::text,$4::uuid) AS result',
  writeOff: 'SELECT public.hcga_mark_inventory_written_off($1::uuid,$2::text,$3::numeric) AS result',
  verify: 'SELECT public.verify_my_inventory_item($1::uuid,$2::text,$3::text) AS result'
}

export const call = createCaller(queries)
