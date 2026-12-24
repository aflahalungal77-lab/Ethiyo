create index if not exists location_points_journey_id_id_idx
  on public.location_points (journey_id, id);

create index if not exists location_points_journey_id_recorded_at_idx
  on public.location_points (journey_id, recorded_at desc);
