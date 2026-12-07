// Keep production builds independent of Google Fonts network availability.
// These system-font stacks preserve the sans/serif roles while allowing the
// site to build reliably in isolated and restricted CI environments.
export const outfit = { className: '' }
export const cormorant = { className: '', variable: '' }
export const ebGaramond = { className: '', variable: '' }

// Tailwind arbitrary-property utilities set the CSS variables consumed by
// styles/globals.css. Browsers will use local system fonts without a network
// request during the Next.js build.
export const fontVariables = '[--font-outfit:Arial] [--font-cormorant:Georgia] [--font-eb:Georgia]'
