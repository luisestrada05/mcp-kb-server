/**
 * Narratives — `narrativas/<area>/*.yaml`: a technical flow end to end
 * ("a revolving credit is born in this SP, checks these rules, goes on to
 * this other one… and ends here"), so an agent touching one object
 * understands where it comes from and where it goes.
 *
 * The steps are structured, not prose: each one names its object. That is
 * what keeps a narrative honest over time — touching `sp:X` surfaces every
 * narrative that walks through it, so whoever changes it knows which story
 * to re-check — and lets the verifier confirm it step by step.
 */
import { readFileSync } from 'node:fs'
import yaml from 'js-yaml'
import type { CheckResult } from './notes.js'
import { findYamlFiles, layerErrors } from './standards.js'
import { stringListErrors } from './lists.js'
import { OBJECT_ID_PATTERN } from './catalog.js'

export const NARRATIVE_ID_PATTERN = /^N-[A-Z]{2,5}-\d{3,4}$/
export const NARRATIVE_STATUSES = ['active', 'draft', 'obsolete'] as const
/** How a step is known: read in the code, told by someone, or from a document. */
export const STEP_SOURCES = ['codigo', 'entrevista', 'documento'] as const
export const NARRATIVE_REQUIRED = [
  'id',
  'titulo',
  'resumen',
  'nace_en',
  'termina_en',
  'pasos',
  'owner',
  'verificado',
  'status',
] as const
export const STEP_REQUIRED = ['objeto', 'que_hace', 'fuente'] as const
/** Past this age a narrative still loads, but validation asks someone to re-check it. */
export const NARRATIVE_MAX_AGE_DAYS = 180

const DATE = /^\d{4}-\d{2}-\d{2}$/

export interface NarrativeStep {
  /** `sp:ALTA_CREDITO`, `table:CREDITO`, `code:<ruta>::<símbolo>`. */
  objeto?: string
  capa?: string
  que_hace?: string
  reglas?: string[]
  lecciones?: string[]
  /** Branches, conditions, what is easy to get wrong here. */
  nota?: string
  fuente?: string
  [key: string]: unknown
}

export interface Narrative {
  id?: string
  titulo?: string
  resumen?: string
  nace_en?: string
  termina_en?: string
  pasos?: NarrativeStep[]
  /** Where this flow stops and another domain's starts. */
  limites?: string[]
  relacionadas?: string[]
  owner?: string
  /** YYYY-MM-DD — last time someone walked the steps against the code. */
  verificado?: string
  /** Interviews, documents: "entrevista: <quién> <fecha>". */
  fuentes?: string[]
  terminos?: string[]
  status?: string
  [key: string]: unknown
}

export interface NarrativeFile {
  file: string
  area: string | null
  narratives: Narrative[]
}

/** Throws on unparseable YAML so the caller reports it instead of skipping silently. */
export function loadNarratives(dir: string): NarrativeFile[] {
  return findYamlFiles(dir).map((file) => {
    // JSON_SCHEMA keeps `verificado: 2026-12-01` as text instead of a Date.
    const doc = (yaml.load(readFileSync(file, 'utf-8'), { schema: yaml.JSON_SCHEMA }) ?? {}) as {
      metadata?: { area?: string }
      narrativas?: unknown
    }
    return {
      file,
      area: doc.metadata?.area ?? null,
      narratives: Array.isArray(doc.narrativas) ? (doc.narrativas as Narrative[]) : [],
    }
  })
}

export function validateNarratives(
  files: NarrativeFile[],
  opts: {
    knownRules?: Set<string>
    knownLessons?: Set<string>
    /** Objects in the catalog; a step outside it gets a warning (nobody knows where to read it). */
    knownObjects?: Set<string>
    layers?: readonly string[]
    maxAgeDays?: number
    today?: Date
  } = {}
): CheckResult {
  const errors: string[] = []
  const warnings: string[] = []
  const seen = new Set<string>()
  const all = new Set(files.flatMap((f) => f.narratives.map((n) => n.id).filter(Boolean)))
  const maxAge = opts.maxAgeDays ?? NARRATIVE_MAX_AGE_DAYS
  const today = opts.today ?? new Date()

  for (const { file, area, narratives } of files) {
    if (!area) errors.push(`${file}: falta metadata.area`)
    if (narratives.length === 0) errors.push(`${file}: no tiene lista "narrativas"`)
    narratives.forEach((n, i) => {
      const label = `${file}: ${n.id ?? `narrativas[${i}]`}`
      for (const field of NARRATIVE_REQUIRED) {
        if (!n[field]) errors.push(`${label}: falta campo obligatorio "${field}"`)
      }
      if (n.id) {
        if (!NARRATIVE_ID_PATTERN.test(n.id))
          errors.push(`${label}: ID no cumple formato N-XXX-NNN`)
        if (seen.has(n.id)) errors.push(`${label}: ID duplicado`)
        seen.add(n.id)
      }
      if (n.status && !(NARRATIVE_STATUSES as readonly string[]).includes(n.status)) {
        errors.push(
          `${label}: status "${n.status}" no es válido (${NARRATIVE_STATUSES.join(', ')})`
        )
      }
      for (const field of ['limites', 'relacionadas', 'fuentes', 'terminos'] as const) {
        errors.push(...stringListErrors(n[field], label, field))
      }
      for (const rel of Array.isArray(n.relacionadas) ? n.relacionadas : []) {
        if (typeof rel === 'string' && !all.has(rel))
          warnings.push(`${label}: relacionada ${rel} no existe (aún)`)
      }

      if (n.verificado !== undefined) {
        if (typeof n.verificado !== 'string' || !DATE.test(n.verificado)) {
          errors.push(`${label}: verificado debe ser una fecha AAAA-MM-DD`)
        } else if (n.status !== 'obsolete') {
          const days = Math.floor((today.getTime() - Date.parse(n.verificado)) / 86_400_000)
          if (days > maxAge)
            warnings.push(
              `${label}: verificada hace ${days} días — recórrela contra el código y actualiza "verificado"`
            )
        }
      }

      if (n.pasos !== undefined) {
        if (!Array.isArray(n.pasos) || n.pasos.length === 0) {
          errors.push(`${label}: "pasos" debe ser una lista no vacía`)
        } else {
          n.pasos.forEach((step, j) => {
            const where = `${label}: paso ${j + 1}`
            if (typeof step !== 'object' || step === null) {
              errors.push(`${where}: debe ser un objeto con objeto / que_hace / fuente`)
              return
            }
            for (const field of STEP_REQUIRED) {
              if (!step[field]) errors.push(`${where}: falta campo obligatorio "${field}"`)
            }
            if (typeof step.objeto === 'string') {
              if (!OBJECT_ID_PATTERN.test(step.objeto)) {
                errors.push(`${where}: objeto "${step.objeto}" debe ser <tipo>:<nombre> (sp:ALTA…)`)
              } else if (opts.knownObjects && !opts.knownObjects.has(step.objeto)) {
                warnings.push(`${where}: ${step.objeto} no está en el catálogo (¿dónde se lee?)`)
              }
            }
            if (step.capa !== undefined) errors.push(...layerErrors(step.capa, opts.layers, where))
            if (step.fuente && !(STEP_SOURCES as readonly string[]).includes(step.fuente)) {
              errors.push(
                `${where}: fuente "${step.fuente}" no es válida (${STEP_SOURCES.join(', ')})`
              )
            } else if (step.fuente && step.fuente !== 'codigo') {
              warnings.push(`${where}: fuente ${step.fuente} — confírmalo en el código`)
            }
            for (const field of ['reglas', 'lecciones'] as const) {
              errors.push(...stringListErrors(step[field], where, field))
            }
            for (const r of Array.isArray(step.reglas) ? step.reglas : []) {
              if (typeof r === 'string' && opts.knownRules && !opts.knownRules.has(r))
                errors.push(`${where}: cita la regla ${r} pero no existe`)
            }
            for (const l of Array.isArray(step.lecciones) ? step.lecciones : []) {
              if (typeof l === 'string' && opts.knownLessons && !opts.knownLessons.has(l))
                errors.push(`${where}: cita la lección ${l} pero no existe`)
            }
          })
        }
      }
    })
  }
  return { errors, warnings }
}
