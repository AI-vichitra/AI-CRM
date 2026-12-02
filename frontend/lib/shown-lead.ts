type Lead = Record<string, any>;

// Every screen saves a whole copy of a lead, and some of its values may be older than the user's last save or
// calculated by the server. Only a comparison with what the user was shown says which ones they changed.
// This is a symbol so it's copied with {...lead}, but never saved, searched or shown as a column.
const SHOWN = Symbol("shown");

/**
 * Remembers the lead as what the user was shown. Only use it for values that came from the server or were
 * saved. If an unsaved value counted as shown, it would never be sent, even if the user chose it again.
 */
export function markAsShown<T extends Lead>(lead: T): T {
  return { ...lead, [SHOWN]: lead };
}

/**
 * The lead after a save, to show in place of the one that was sent. The server's values replace them all,
 * because the lead that was sent still has old values under its other names, and some may not be stored.
 */
export function leadAfterSave(sent: Lead, saved: { row_version?: string | null; lead?: Lead | null }): Lead {
  if (!saved.lead) return markAsShown(sent);
  const blank = Object.fromEntries(Object.keys(sent).map((name) => [name, name.startsWith("_") ? sent[name] : ""]));
  return markAsShown({ ...blank, ...saved.lead, _row_version: saved.row_version ?? sent._row_version });
}

/**
 * A copy of the lead to save with the user's changes. They're always sent, even if they match what was shown,
 * because an earlier change to the same field may still be saving.
 */
export function withChanges(lead: Lead, changes: Lead): Lead {
  const shown = (lead as any)[SHOWN];
  const notShown = Object.fromEntries(Object.keys(changes).map((name) => [name, undefined]));
  return { ...lead, ...changes, ...(shown && { [SHOWN]: { ...shown, ...notShown } }) };
}

/**
 * A change to the name a value was shown under. It's also copied to these other names if they're the same.
 * Anything else there wasn't shown to the user, so it must not be replaced.
 */
export function changeShown(lead: Lead, name: string, value: string, copies: string[] = []): Lead {
  const names = [name, ...copies.filter((copy) => copy !== name && (lead[copy] || "") === (lead[name] || ""))];
  return Object.fromEntries(names.map((each) => [each, value]));
}

/**
 * The lead with these changes undone, where a field still has the value they gave it: it goes back to what the
 * user was shown. A field that wasn't shown is removed, so it isn't sent blank. Without a marker, nothing changes.
 */
export function undoChanges(lead: Lead, changes: Lead): Lead {
  const shown: Lead | undefined = (lead as any)[SHOWN];
  if (!shown) return lead;
  const undone = { ...lead };
  for (const name of Object.keys(changes)) {
    if (lead[name] !== changes[name]) continue;
    if (shown[name] === undefined) delete undone[name];
    else undone[name] = shown[name];
  }
  return undone;
}

/** The fields to send. If there's nothing to compare with, that's all of them, so no change is lost. */
export function changedFields(lead: Lead): Lead {
  const shown: Lead = (lead as any)[SHOWN] ?? {};
  return Object.fromEntries(
    Object.entries(lead).filter(([name, value]) => !name.startsWith("_") && value !== shown[name])
  );
}
