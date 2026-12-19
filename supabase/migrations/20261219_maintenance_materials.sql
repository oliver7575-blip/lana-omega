-- Material requests: maintenance staff ask for parts/supplies (WhatsApp or panel), managers approve and track them.
create table if not exists maintenance_materials (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  task_id uuid references maintenance_tasks(id) on delete set null,
  item text not null,
  quantity numeric not null default 1 check (quantity > 0),
  unit text,
  est_cost numeric check (est_cost is null or est_cost >= 0),
  actual_cost numeric check (actual_cost is null or actual_cost >= 0),
  supplier text,
  note text,
  status text not null default 'requested' check (status in ('requested','approved','rejected','ordered','received','cancelled')),
  requested_by_staff uuid references maintenance_staff(id) on delete set null,
  requested_by_name text,
  source text not null default 'panel' check (source in ('panel','whatsapp')),
  source_text text,
  decided_by text,
  decided_at timestamptz,
  decision_note text,
  ordered_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists maintenance_materials_tenant_status on maintenance_materials (tenant_id, status, created_at desc);
create index if not exists maintenance_materials_task on maintenance_materials (task_id);
alter table maintenance_materials enable row level security;
drop policy if exists maintenance_materials_tenant on maintenance_materials;
create policy maintenance_materials_tenant on maintenance_materials for all
  using (tenant_id = current_maintenance_tenant_id()) with check (tenant_id = current_maintenance_tenant_id());
