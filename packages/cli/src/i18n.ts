import yogurtEs from '../../../app/src/shared/locales/es.json'
import { matchLocale, setLanguage, translate, type Table, type Vars } from '../../../app/src/shared/i18n'
import kefirEs from './locales/es.json'

/**
 * The CLI speaks Spanish when the computer is in Spanish, English otherwise (the plan). English text is the key, as in
 * Yogurt: Spanish comes from Kefir's own table (locales/es.json) and, for what Yogurt already says, from Yogurt's.
 */
export type Lang = 'es' | 'en'
export const cliLanguage = (languages: readonly string[]): Lang => (matchLocale(languages) === 'es' ? 'es' : 'en')

export const TABLES: Record<string, Table> = { es: { ...(yogurtEs as Table), ...(kefirEs as Table) } }

let lang: Lang = 'en'
/** also Yogurt's own language, so what its modules write (an exported file's headings) is in the same one */
export function useLanguage(l: Lang) { lang = l; setLanguage(l) }
export const language = (): Lang => lang
export const t = (text: string, vars?: Vars): string => translate(TABLES, lang, text, vars)
