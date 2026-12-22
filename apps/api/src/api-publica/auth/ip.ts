import { isIP } from 'node:net';

/** `::ffff:1.2.3.4` (IPv4 numa conexão IPv6) → `1.2.3.4`. */
export function normalizarIp(ip: string | undefined | null): string | null {
  if (!ip) return null;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const s = v4 ? v4[1] : ip;
  return isIP(s) ? s : null;
}
