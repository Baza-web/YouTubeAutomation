/** Whether the Advertisements module is switched on (server only; mirrors advertisementsEnabled in @baza/api). */
export function adsEnabled(): boolean {
  return process.env.ADVERTISEMENTS_ENABLED === '1' || process.env.ADVERTISEMENTS_ENABLED === 'true';
}
