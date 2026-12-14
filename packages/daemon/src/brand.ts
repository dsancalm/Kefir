/**
 * What Yogurt's modules tell the person can name Yogurt (setup.ts: "Yogurt needs a Mac with at least 8 GB of memory"):
 * in Kefir it is Kefir that runs, so the name is changed where kefird passes such a text on.
 */
export const asKefir = <T extends { message?: string | null }>(s: T): T =>
  s.message ? { ...s, message: s.message.replace(/\bYogurt\b/g, 'Kefir') } : s
