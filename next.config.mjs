/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    // Type errors must fail the build (audit finding A4).
    ignoreBuildErrors: false,
  },
  // Allow local network devices (phones, tablets on the same Wi-Fi) to
  // access HMR/webpack dev resources without the cross-origin block warning.
  allowedDevOrigins: [
    '192.168.29.112',
    '192.168.*.*',
  ],
  // Security headers (audit SEC-04, 15 Dec 2026). No runtime cost. Framing is allowed only by our own pages
  // (Puck shop editor, print preview); camera / microphone / location only for this site (scanner, voice
  // order, shop GPS). A full Content-Security-Policy is deliberately not set yet: it can silently break
  // Google sign-in, Blob photos or PDFs and needs a report-only trial first.
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
      ],
    }]
  },
  // Send the extra production alias to the primary domain so the Google OAuth
  // callback and session cookie always live on the same host.
  // localhost is deliberately NOT redirected, so the app can run on a laptop.
  async redirects() {
    return ['shayona-inventory-managment.vercel.app'].map((host) => ({
      source: '/:path*',
      has: [{ type: 'host', value: host }],
      destination: 'https://shayona-footwear.vercel.app/:path*',
      permanent: false,
    }))
  },
}

export default nextConfig