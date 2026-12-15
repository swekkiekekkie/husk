/**
 * Loads one record.
 * @param id the record id
 * @param opts extra options
 */
export function load(id: string, opts: { fresh: boolean }): string {
  return opts.fresh ? id : id.trim();
}
