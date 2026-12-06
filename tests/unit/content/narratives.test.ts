import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../src/db/Database.js'
import { runMigrations } from '../../../src/db/migrations.js'
import { EntityRepo } from '../../../src/repos/EntityRepo.js'
import { EdgeRepo } from '../../../src/repos/EdgeRepo.js'
import { SearchRepo } from '../../../src/repos/SearchRepo.js'
import type { IngestionContext } from '../../../src/cli/plugin.js'
import { loadNarratives, validateNarratives } from '../../../src/content/narratives.js'
import { ingestNarratives } from '../../../src/content/ingest.js'

const FLUJO = `
metadata:
  area: creditos
narrativas:
  - id: N-CRE-001
    titulo: Alta de un crédito revolvente
    resumen: Desde que se captura la solicitud hasta que queda la línea disponible.
    nace_en: Pantalla de alta, que llama al servicio de alta
    termina_en: Línea disponible y primer corte programado
    pasos:
      - objeto: sp:ALTA_CREDITO
        capa: bd
        que_hace: Valida al cliente y registra la solicitud
        reglas: [R-CRE-001]
        fuente: codigo
      - objeto: sp:ASIGNA_LINEA
        capa: bd
        que_hace: Calcula y asigna la línea
        nota: Si el cliente ya tiene línea, la reemplaza
        fuente: entrevista
    limites: ["La cobranza no es de este flujo: ver N-CRE-002"]
    relacionadas: [N-CRE-002]
    owner: equipo-creditos
    verificado: 2026-11-01
    fuentes: ["entrevista: experto, 2026-11-01"]
    status: active
  - id: N-CRE-002
    titulo: Cobranza de un crédito revolvente
    resumen: Corte y cobro.
    nace_en: Batch nocturno
    termina_en: Pago aplicado
    pasos:
      - objeto: sp:CORTE
        que_hace: Genera el corte
        fuente: codigo
    owner: equipo-creditos
    verificado: 2025-01-01
    status: active
`

describe('content/narratives', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-narratives-'))
    mkdirSync(join(tmp, 'creditos'))
    mkdirSync(join(tmp, '_plantillas'))
    writeFileSync(join(tmp, '_plantillas', 'narrativa.yaml'), 'narrativas: [{ id: nope }]')
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('accepts a flow, warns on stale dates, unconfirmed steps and objects outside the catalog', () => {
    writeFileSync(join(tmp, 'creditos', 'revolvente.yaml'), FLUJO)
    const files = loadNarratives(tmp)
    const { errors, warnings } = validateNarratives(files, {
      knownRules: new Set(['R-CRE-001']),
      knownObjects: new Set(['sp:ALTA_CREDITO', 'sp:CORTE']),
      layers: ['bd', 'ms', 'web'],
      today: new Date('2026-12-06'),
    })
    expect(errors).toEqual([])
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('N-CRE-001: paso 2: sp:ASIGNA_LINEA no está en el catálogo'),
        expect.stringContaining('N-CRE-001: paso 2: fuente entrevista — confírmalo en el código'),
        expect.stringMatching(/N-CRE-002: verificada hace \d+ días/),
      ])
    )
    expect(warnings.some((w) => w.includes('N-CRE-001: verificada hace'))).toBe(false)
  })

  it('rejects bad ids, missing steps fields, bad objects, sources, dates and unknown rules', () => {
    writeFileSync(
      join(tmp, 'creditos', 'mal.yaml'),
      `
metadata:
  area: creditos
narrativas:
  - id: CRE-1
    titulo: x
    resumen: x
    nace_en: x
    termina_en: x
    owner: x
    verificado: ayer
    status: lista
    pasos:
      - objeto: ALTA_CREDITO
        que_hace: x
        fuente: rumor
        reglas: [R-NO-001]
      - objeto: sp:X
`
    )
    const { errors } = validateNarratives(loadNarratives(tmp), {
      knownRules: new Set(['R-CRE-001']),
    })
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('formato N-XXX-NNN'),
        expect.stringContaining('verificado debe ser una fecha'),
        expect.stringContaining('status "lista"'),
        expect.stringContaining('objeto "ALTA_CREDITO" debe ser <tipo>:<nombre>'),
        expect.stringContaining('fuente "rumor"'),
        expect.stringContaining('cita la regla R-NO-001 pero no existe'),
        expect.stringContaining('paso 2: falta campo obligatorio "que_hace"'),
      ])
    )
  })

  it('ingests the flow as readable steps, findable by any object it walks through', () => {
    writeFileSync(join(tmp, 'creditos', 'revolvente.yaml'), FLUJO)
    const db = new Database({ path: join(tmp, 'kb.db') })
    runMigrations(db)
    const logs: string[] = []
    const ctx: IngestionContext = {
      db,
      entities: new EntityRepo(db),
      edges: new EdgeRepo(db),
      search: new SearchRepo(db),
      options: {},
      log: (msg) => logs.push(msg),
    }
    try {
      const result = ingestNarratives(ctx, loadNarratives(tmp))
      expect(result).toEqual({ narratives: 2, edges: 4 })

      const n = ctx.entities.getById('narrative:N-CRE-001')
      expect(n?.body).toContain('Nace en: Pantalla de alta')
      expect(n?.body).toContain(
        '1. sp:ALTA_CREDITO (bd): Valida al cliente y registra la solicitud [R-CRE-001]'
      )
      expect(n?.body).toContain(
        '2. sp:ASIGNA_LINEA (bd): Calcula y asigna la línea — según entrevista, sin confirmar en el código'
      )
      expect(n?.body).toContain('   Ojo: Si el cliente ya tiene línea, la reemplaza')
      expect(n?.body).toContain('Termina en: Línea disponible')
      expect(n?.metadata).toMatchObject({
        verified: '2026-11-01',
        objects: ['sp:ALTA_CREDITO', 'sp:ASIGNA_LINEA'],
      })

      expect(ctx.search.byTerm('asigna_linea').map((h) => h.id)).toContain('narrative:N-CRE-001')
      expect(
        ctx.search
          .byTerm('narrativa')
          .map((h) => h.id)
          .sort()
      ).toEqual(['narrative:N-CRE-001', 'narrative:N-CRE-002'])
      expect(
        ctx.edges
          .outgoing('narrative:N-CRE-001')
          .map((e) => `${e.relation} ${e.dst}`)
          .sort()
      ).toEqual([
        'flows_through sp:ALTA_CREDITO',
        'flows_through sp:ASIGNA_LINEA',
        'relates_to narrative:N-CRE-002',
      ])
      expect(ctx.entities.getById('sp:ASIGNA_LINEA')?.type).toBe('stored_procedure')
      expect(logs).toContain(
        'WARN: narrative:N-CRE-001 apunta a la regla R-CRE-001, que no está en la KB'
      )
    } finally {
      db.close()
    }
  })
})
