// M2 Phase D merge policy. Every rule here is conservative: the simulator may
// insert source-only rows and update source-only changes when Production is
// provably unchanged; it never deletes, and anything else becomes a review item.
//   insert: 'auto' | 'review' | 'never'      update: 'auto' | 'review' | 'never'
//   remapIdentity: source-only rows of append-only identity tables get new
//   Production ids (no foreign key references these ids; verified in m2-compare).

// Supabase platform internals are not migrated (backend AGENTS.md rule 15).
// Storage metadata is reconciled against physical files by m2-storage-backup.mjs.
export const NOT_MIGRATED = [/^auth\.(?!users$)/, /^storage\./, /^supabase_migrations\./]
// Standalone-only tables that exist only in ASS Production and are never merged.
export const PRODUCTION_ONLY = new Set(['public.ass_database_bootstrap', 'public.ass_migration_history',
  'auth.refresh_sessions'])

const appendOnlyLogs = ['public.assessment_audit_log', 'public.attendance_manual_audit', 'public.attendance_raw_logs',
  'public.authorization_audit_log', 'public.employee_change_history', 'public.employee_reporting_history',
  'public.employee_task_history', 'public.kpi_cycle_audit', 'public.kpi_review_audit', 'public.request_events',
  'public.user_notifications', 'public.leave_ledger']

const rules = new Map([
  // Accounts and credentials: never overwrite; new source accounts need owner approval.
  ['auth.users', { insert: 'review', update: 'never', reason: 'credentials, password hashes and login state' }],
  ['public.app_users', { insert: 'review', update: 'review', reason: 'account status, MFA and first-login state' }],
  ['public.user_roles', { insert: 'review', update: 'never', reason: 'role grants are preserved as in Production' }],
  ['public.app_user_shortcuts', { insert: 'review', update: 'review', reason: 'follows account approval' }],
  // Payroll: import as recorded, never recalculate; changes to existing runs are reviewed.
  ['public.payroll_runs', { insert: 'auto', update: 'review', reason: 'finalized payroll must not change automatically' }],
  ['public.payroll_employee_results', { insert: 'auto', update: 'review', reason: 'no recalculation of payroll results' }],
  ['public.payroll_employee_overrides', { insert: 'auto', update: 'review', reason: 'payroll inputs' }],
  ['public.payroll_employee_period_controls', { insert: 'auto', update: 'review', reason: 'payroll inputs' }],
  ['public.payroll_access_control', { insert: 'never', update: 'never', reason: 'Production payroll PIN/access' }],
  ['public.payroll_policies', { insert: 'review', update: 'review', reason: 'payroll configuration' }],
  // Payroll inputs and leave balances are owner decisions, never applied automatically.
  ['public.employee_compensations', { insert: 'review', update: 'review', reason: 'payroll input: compensation (owner approval)' }],
  ['public.employee_loans', { insert: 'review', update: 'review', reason: 'payroll input: loan (owner approval)' }],
  ['public.employee_loan_installments', { insert: 'review', update: 'review', reason: 'payroll input: loan (owner approval)' }],
  ['public.employee_deposit_accounts', { insert: 'review', update: 'review', reason: 'payroll input: deposit account (owner approval)' }],
  ['public.employee_deposit_ledger', { insert: 'review', update: 'review', reason: 'payroll input: deposit account (owner approval)' }],
  ['public.employee_leave_balances', { insert: 'review', update: 'review', reason: 'leave balance (owner approval)' }],
  // Employee status changes drive account status (offboarding); decide them together with the account.
  ['public.employees', { insert: 'auto', update: 'auto', reviewColumns: ['status', 'inactive_date', 'lifecycle_status',
    'separation_effective_date'], reviewReason: 'employee status/offboarding, decided with the linked account status' }],
  ...appendOnlyLogs.map(table => [table, { insert: 'auto', update: 'never', remapIdentity: true,
    reason: 'append-only history; Production entries are preserved' }])
])

// Business keys (payroll period, employee/date attendance, run/employee results,
// employee number and work email) are Production unique indexes; m2-compare checks
// every imported or updated row against all of them.
export function tableRule(name) {
  if (NOT_MIGRATED.some(pattern => pattern.test(name))) return { insert: 'never', update: 'never', reason: 'not migrated' }
  if (PRODUCTION_ONLY.has(name)) return { insert: 'never', update: 'never', reason: 'Production-only table' }
  return rules.get(name) ?? { insert: 'auto', update: 'auto', reason: 'default' }
}

// Business columns holding Supabase Storage paths (same map as the Phase 5 reconciliation).
// Production keeps objects at <STORAGE_LOCAL_ROOT>/<bucket>/<object name>.
export const ATTACHMENT_COLUMNS = {
  'public.employees': { profile_photo_path: 'employee-photos' },
  'public.employee_change_history': { old_data: 'employee-photos', new_data: 'employee-photos' },
  'public.app_users': { avatar_path: 'employee-avatars' },
  'public.announcements': { attachment_path: 'announcement-files' },
  'public.payroll_accountability_attachments': { file_path: 'payroll-accountability-files' },
  'public.training_materials': { file_path: 'training-materials' },
  'public.dinas_reports': { documentation_photos: 'dinas-files' },
  'public.fleet_asset_documents': { file_path: 'fleet-asset-docs' },
  'public.office_vehicles': { photo_url: 'office-vehicle-photos', stnk_photo: 'office-vehicle-photos' },
  'public.office_vehicle_usages': { fuel_purchase_photo: 'office-vehicle-photos',
    body_photos_start: 'office-vehicle-photos', body_photos_end: 'office-vehicle-photos',
    checklist_start: 'office-vehicle-photos', checklist_end: 'office-vehicle-photos' }
}

// Three-way classes that always need a human decision.
export const CONFLICTS = new Set(['new_both_conflict', 'both_modified_conflict', 'source_deleted_production_modified',
  'production_deleted_source_modified'])
