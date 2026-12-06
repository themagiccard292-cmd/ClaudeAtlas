import * as net from 'net'

/** Which addresses an agent's browser may visit: public http(s) websites only - never this PC or the local network. (Pure functions: no Electron here, so they are unit-tested.) */
export function isPrivateHost(hostname: string): boolean {
  let h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h.endsWith('.corp')) return true
  const v = net.isIP(h)
  if (v === 0) return !h.includes('.') // single-label names ("router", "intranet") are internal
  if (v === 6) {
    // The URL parser normalises "[::ffff:10.0.0.1]" to "::ffff:a00:1", so never try to pick IPv4 out of an IPv6 text form.
    // Refuse every IPv6 form that can carry or tunnel an IPv4 address (mapped/compatible "::x", NAT64 64:ff9b::, 6to4 2002::, Teredo 2001::),
    // plus unique-local, link-local and multicast. Public IPv6 sites (2xxx:/3xxx: other than those) are fine.
    return h.startsWith('::') || h.startsWith('64:ff9b:') || h.startsWith('2002:') || /^2001:0{0,4}:/.test(h) || /^f[cdef]/.test(h) || /^fe[89ab]/.test(h)
  }
  const [a, b] = h.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
}

export function urlAllowed(u: string, allowPrivate = false): boolean {
  try {
    const url = new URL(u)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    return allowPrivate || !isPrivateHost(url.hostname)
  } catch {
    return false
  }
}
