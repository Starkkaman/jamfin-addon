// Shapes of Home Assistant websocket replies (no runtime imports).
export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

export interface HaDevice {
  id: string;
  name: string | null;
  name_by_user: string | null;
  manufacturer: string | null;
  model: string | null;
  area_id: string | null;
  config_entries: string[];
}

export interface HaEntity {
  entity_id: string;
  name: string | null;
  original_name?: string | null;
  platform: string;
  device_id: string | null;
  area_id: string | null;
  config_entry_id: string | null;
  disabled_by: string | null;
  hidden_by: string | null;
  unique_id?: string;
}

/** One entry of `config/auth/list`. */
export interface HaAuthUser {
  id: string;
  username: string | null;
  name: string;
  is_owner: boolean;
  is_active: boolean;
  system_generated: boolean;
  group_ids: string[];
  /** Newer HA versions; older ones only have group_ids. */
  is_admin?: boolean;
}

export interface HaEvent {
  event_type: string;
  data: Record<string, unknown>;
}
