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
import { loadConstitution, validateConstitution } from '../../../src/content/constitution.js'
import { ingestConstitution, ingestCatalog } from '../../../src/content/ingest.js'
import { loadCatalog } from '../../../src/content/catalog.js'
import { loadStandards } from '../../../src/content/standards.js'
import { ingestStandardFiles } from '../../../src/content/ingest.js'

const DOMINIOS = `
dominios:
  - id: dominio-a
    descripcion: Resuelve A
    repos: [bd-a]
    responsable_de: ["tablas AAA*"]
    no_es_responsable_de: ["datos de B"]
  - id: dominio-b
    repos: [bd-b]
    responsable_de: ["tablas BBB*"]
`

const PRINCIPIOS = `
principios:
  - id: CONST-001
    summary: Cada función vive en el repo de su dominio
    severidad: bloqueante
    verificacion: automatica
    rationale: heredado, sin documentar
`

describe('content/constitution', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-constitution-'))
    mkdirSync(join(tmp, 'constitucion', '_plantillas'), { recursive: true })
    writeFileSync(
      join(tmp, 'constitucion', '_plantillas', 'dominios.yaml'),
      'dominios: [{ id: "NO VALE" }]'
    )
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('loads domains and principles and skips templates', () => {
    writeFileSync(join(tmp, 'constitucion', 'dominios.yaml'), DOMINIOS)
    writeFileSync(join(tmp, 'constitucion', 'principios.yaml'), PRINCIPIOS)
    const files = loadConstitution(join(tmp, 'constitucion'))
    expect(files.flatMap((f) => f.domains)).toHaveLength(2)
    expect(files.flatMap((f) => f.principles)).toHaveLength(1)
    expect(validateConstitution(files).errors).toEqual([])
  })

  it('reports missing fields, bad enums, duplicates and unknown repos', () => {
    writeFileSync(
      join(tmp, 'constitucion', 'mal.yaml'),
      `
dominios:
  - id: Dominio A
    repos: [bd-x]
  - id: dup
    repos: [bd-a]
    responsable_de: [x]
  - id: dup
    repos: [bd-a]
    responsable_de: [x]
principios:
  - id: P-1
    summary: algo
    severidad: alta
    verificacion: magia
`
    )
    const { errors, warnings } = validateConstitution(loadConstitution(join(tmp, 'constitucion')), {
      knownRepos: new Set(['bd-a']),
    })
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('falta campo obligatorio "responsable_de"'),
        expect.stringContaining('ID en minúsculas'),
        expect.stringContaining('repo "bd-x" no está en el catálogo'),
        expect.stringContaining('dup: ID duplicado'),
        expect.stringContaining('formato CONST-NNN'),
        expect.stringContaining('severidad "alta"'),
        expect.stringContaining('verificacion "magia"'),
      ])
    )
    expect(warnings).toEqual([expect.stringContaining('sin "rationale"')])
  })

  it('ingests domains and principles, findable by "constitucion", and links domains to repos', () => {
    const db = new Database({ path: join(tmp, 'kb.db') })
    runMigrations(db)
    const ctx = {
      db,
      entities: new EntityRepo(db),
      edges: new EdgeRepo(db),
      search: new SearchRepo(db),
      log: () => {},
      options: {},
    } as unknown as IngestionContext

    mkdirSync(join(tmp, 'catalogo'))
    writeFileSync(
      join(tmp, 'catalogo', 'repos.yaml'),
      'repos:\n  - id: bd-a\n    layer: bd\n    url: git@example.com:org/bd-a.git\n'
    )
    ingestCatalog(ctx, loadCatalog(join(tmp, 'catalogo')))

    writeFileSync(join(tmp, 'constitucion', 'dominios.yaml'), DOMINIOS)
    writeFileSync(join(tmp, 'constitucion', 'principios.yaml'), PRINCIPIOS)
    const result = ingestConstitution(ctx, loadConstitution(join(tmp, 'constitucion')))

    expect(result).toEqual({ domains: 2, principles: 1, edges: 1 })
    expect(
      ctx.search
        .byTerm('constitucion')
        .map((h) => h.id)
        .sort()
    ).toEqual(['domain:dominio-a', 'domain:dominio-b', 'principle:CONST-001'])
    expect(ctx.search.byTerm('bd-a').map((h) => h.id)).toContain('domain:dominio-a')
    expect(ctx.search.byTerm('verificacion:automatica').map((h) => h.id)).toEqual([
      'principle:CONST-001',
    ])
    expect(ctx.entities.getById('domain:dominio-a')?.body).toContain('No es responsable de')
    db.close()
  })

  it('indexes a standard by its gate and verification so the reviewer can ask for them', () => {
    const db = new Database({ path: join(tmp, 'kb2.db') })
    runMigrations(db)
    const ctx = {
      db,
      entities: new EntityRepo(db),
      edges: new EdgeRepo(db),
      search: new SearchRepo(db),
      log: () => {},
      options: {},
    } as unknown as IngestionContext
    mkdirSync(join(tmp, 'standards', 'bd'), { recursive: true })
    writeFileSync(
      join(tmp, 'standards', 'bd', 'sql.yaml'),
      `
metadata: { technology: sybase, layer: bd }
standards:
  - id: STD-SYB-001
    category: structure
    summary: Sin select asterisco en tablas permanentes
    level: must
    rationale: heredado, sin documentar
    owner: equipo
    status: active
    verificacion: automatica
    gate: BD-03
`
    )
    ingestStandardFiles(ctx, loadStandards(join(tmp, 'standards')))
    expect(ctx.search.byTerm('bd-03').map((h) => h.id)).toEqual(['standard:STD-SYB-001'])
    expect(ctx.search.byTerm('verificacion:automatica').map((h) => h.id)).toEqual([
      'standard:STD-SYB-001',
    ])
    expect(ctx.entities.getById('standard:STD-SYB-001')?.metadata).toMatchObject({
      verificacion: 'automatica',
      gate: 'BD-03',
    })
    db.close()
  })
})
