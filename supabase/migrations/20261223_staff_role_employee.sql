-- New panel role: Employee (below Admin).
alter table public.staff_users drop constraint if exists staff_users_role_check;
alter table public.staff_users add constraint staff_users_role_check check (role = any (array['owner','admin','employee','staff','observer']));
