/**
 * Loads one record.
 * @param id the record id
 * @param options extra options
 */
export function load(id: string, options: { fresh: boolean }): string {
  return options.fresh ? id : id.trim();
}
