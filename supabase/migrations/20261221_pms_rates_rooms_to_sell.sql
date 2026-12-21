alter table pms_rates add column if not exists rooms_to_sell int check (rooms_to_sell is null or rooms_to_sell >= 0);
