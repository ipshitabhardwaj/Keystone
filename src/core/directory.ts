/**
 * A directory entry says which organisation exists and what it has a remit over. It holds
 * no rules. An organisation may only publish rules triggered by facts in its remit (or its
 * own permits), so Keystone can tell which organisations a goal reaches. The entries
 * themselves come from a scenario.
 */
export interface DirectoryEntry {
  id: string;
  name: string;
  role: string;
  scope: readonly string[];
}
