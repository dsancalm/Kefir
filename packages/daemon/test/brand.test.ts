import { describe, expect, it } from 'vitest'
import { asKefir } from '../src/brand'
import { tooWeak } from '../../../app/src/main/localCheck'

describe('asKefir', () => {
  it("names Kefir in what Yogurt's setup says, as kefir status shows it", () => {
    const said = tooWeak({ os: 'darwin', gpu: { kind: 'none' }, cores: 8 } as Parameters<typeof tooWeak>[0], false) ?? ''
    expect(said).toContain('Yogurt')
    expect(asKefir({ phase: 'error', message: said }).message).toBe('Kefir needs a Mac with at least 8 GB of memory.')
  })
  it('leaves everything else as it was', () => {
    const s: { phase: string; message?: string } = { phase: 'ready' }
    expect(asKefir(s)).toBe(s)
    expect(asKefir({ phase: 'error', message: 'Yogurtness' }).message).toBe('Yogurtness')
  })
})
