-- Cleaning module (branch cleaning-panel). Purely additive: two new tables, nothing existing is changed.

create table if not exists public.room_cleaning (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_id text not null,               -- the PMS room id (Cloudbeds roomID)
  room_name text,
  status text not null default 'clean' check (status in ('dirty', 'clean')),
  status_at timestamptz not null default now(),
  status_by text,
  service_date date,                   -- a stayover room that gets cleaned on this day
  note text,
  ready_notified_reservation text,     -- the arriving booking already told "your room is ready"
  ready_notified_at timestamptz,
  unique (tenant_id, room_id)
);
alter table public.room_cleaning enable row level security;
create policy room_cleaning_tenant_isolation on public.room_cleaning for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

create table if not exists public.room_cleaning_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_id text not null,
  room_name text,
  event_type text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists room_cleaning_events_tenant_created on public.room_cleaning_events (tenant_id, created_at desc);
alter table public.room_cleaning_events enable row level security;
create policy room_cleaning_events_tenant_isolation on public.room_cleaning_events for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

-- Live updates in the panel (applied 2026-12-07).
alter publication supabase_realtime add table public.room_cleaning;

-- A scheduled stay-over clean skipped for one day (applied 2026-12-07).
alter table public.room_cleaning add column if not exists skip_date date;

-- Cleaning staff (with assigned rooms) and guest cleaning requests routed through them (applied 2026-12-08).
create table if not exists public.cleaning_staff (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  phone text not null,
  active boolean not null default true,
  language text not null default 'es',
  work_start time not null default '08:00',
  work_end time not null default '17:00',
  weekly_days_off int[] not null default '{}',
  unavailable_from date,
  unavailable_until date,
  room_ids text[] not null default '{}',
  created_at timestamptz not null default now()
);
alter table public.cleaning_staff enable row level security;
create policy cleaning_staff_tenant_isolation on public.cleaning_staff for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

create table if not exists public.cleaning_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text not null,
  room_id text,
  room_name text,
  summary text not null,
  urgency text not null default 'normal',
  conversation_id uuid references public.conversations(id) on delete set null,
  guest_id uuid references public.guests(id) on delete set null,
  escalation_id uuid references public.escalations(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','notified','accepted','held','done','cancelled')),
  assigned_kind text check (assigned_kind in ('cleaning','maintenance')),
  assigned_staff_id uuid,
  assigned_name text,
  tried_staff_ids uuid[] not null default '{}',
  notified_at timestamptz,
  accepted_at timestamptz,
  done_at timestamptz,
  due_at timestamptz,
  log jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create index if not exists cleaning_requests_open on public.cleaning_requests (tenant_id, status);
alter table public.cleaning_requests enable row level security;
create policy cleaning_requests_tenant_isolation on public.cleaning_requests for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
alter publication supabase_realtime add table public.cleaning_requests;

-- "Room ready" email template (applied 2026-12-08).
alter table public.email_templates drop constraint email_templates_purpose_check;
alter table public.email_templates add constraint email_templates_purpose_check check (purpose = any (array['new_reservation','arrival_reminder','arrival_time_reminder','post_stay','room_ready']));

-- Clock in / out and each cleaner's private page link (applied 2026-12-08).
alter table public.cleaning_staff
  add column if not exists clocked_in boolean not null default false,
  add column if not exists clocked_in_at timestamptz,
  add column if not exists access_token text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
create unique index if not exists cleaning_staff_access_token on public.cleaning_staff (access_token);
create table if not exists public.cleaning_shifts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  staff_id uuid not null references public.cleaning_staff(id) on delete cascade,
  clock_in timestamptz not null default now(),
  clock_out timestamptz
);
create index if not exists cleaning_shifts_staff on public.cleaning_shifts (staff_id, clock_in desc);
alter table public.cleaning_shifts enable row level security;
create policy cleaning_shifts_tenant_isolation on public.cleaning_shifts for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
alter publication supabase_realtime add table public.cleaning_staff;

-- Cleaner logins (username + password created in the panel) (applied 2026-12-08).
alter table public.cleaning_staff
  add column if not exists auth_uid uuid unique,
  add column if not exists username text;

-- Phone number on panel staff accounts (applied 2026-12-08).
alter table public.staff_users add column if not exists phone text;

-- Cleaning work registry (applied 2026-12-08). One done row = one paid unit (room_check / half / full) by a staff member.
create table if not exists public.cleaning_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  staff_id uuid references public.cleaning_staff(id) on delete set null,
  staff_name text,
  room_id text not null,
  room_name text,
  kind text not null check (kind in ('room_check','half','full')),
  status text not null default 'open' check (status in ('open','done')),
  created_at timestamptz not null default now(),
  done_at timestamptz,
  done_by text,
  source text not null default 'added' check (source in ('added','room_marked'))
);
create index if not exists cleaning_tasks_open on public.cleaning_tasks (tenant_id, status, created_at desc);
alter table public.cleaning_tasks enable row level security;
create policy cleaning_tasks_tenant_isolation on public.cleaning_tasks for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
alter publication supabase_realtime add table public.cleaning_tasks;
-- A guest who declined cleaning: room counts as ready, but no unit of work is recorded.
alter table public.room_cleaning add column if not exists declined_date date;

-- Helping each other: requests to take a task in another cleaner's room (applied 2026-12-08).
alter table public.cleaning_tasks drop constraint if exists cleaning_tasks_status_check;
alter table public.cleaning_tasks add constraint cleaning_tasks_status_check check (status in ('open','done','pending','rejected'));
alter table public.cleaning_tasks add column if not exists owner_staff_ids uuid[] not null default '{}';
alter table public.cleaning_tasks add column if not exists decided_by text;
alter table public.room_cleaning add column if not exists helper_staff_id uuid;
alter table public.room_cleaning add column if not exists helper_date date;

-- Picked rooms (applied 2026-12-08).
alter table public.cleaning_tasks drop constraint if exists cleaning_tasks_source_check;
alter table public.cleaning_tasks add constraint cleaning_tasks_source_check check (source in ('added','room_marked','picked'));

-- + Tareas: who asked for the task (applied 2026-12-08).
alter table public.cleaning_tasks add column if not exists requested_by text check (requested_by in ('guest','office'));

-- 2026-12-08: check-in / check-out kept by the app for PMSs without one (Lodgify / Lalo).
create table if not exists public.local_stay_status (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reservation_id text not null,
  checked_in_at timestamptz,
  checked_in_by text,
  checked_out_at timestamptz,
  checked_out_by text,
  created_at timestamptz not null default now(),
  unique (tenant_id, reservation_id)
);
alter table public.local_stay_status enable row level security;
create policy local_stay_status_tenant on public.local_stay_status
  for all using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
