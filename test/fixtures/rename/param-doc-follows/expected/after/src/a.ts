/**
 * Loads one record.
 * @param recordId the record id
 * @param opts extra options
 */
export function load(recordId: string, opts: { fresh: boolean }): string {
  return opts.fresh ? recordId : recordId.trim();
}
