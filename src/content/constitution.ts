/**
 * Project constitution — `constitucion/*.yaml`: which domain owns what
 * (`dominios`) and which architecture principles are not negotiable
 * (`principios`).
 *
 * Rules say what the business does, standards say how code is written; the
 * constitution says where each thing belongs and why. A PR reviewer reads it
 * to build its checklist ("this change touches another domain's objects").
 */
import { readFileSync } from 'node:fs'
import yaml from 'js-yaml'
import type { CheckResult } from './notes.js'
import { findYamlFiles } from './standards.js'

export const DOMAIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const PRINCIPLE_ID_PATTERN = /^CONST-\d{3,4}$/
export const PRINCIPLE_SEVERITIES = ['bloqueante', 'advertencia'] as const
export const VERIFICATIONS = ['automatica', 'llm', 'humana'] as const
export const PRINCIPLE_STATUSES = ['active', 'draft', 'deprecated'] as const
export const DOMAIN_REQUIRED = ['id', 'repos', 'responsable_de'] as const
export const PRINCIPLE_REQUIRED = ['id', 'summary', 'severidad', 'verificacion'] as const

export interface Domain {
  id?: string
  descripcion?: string
  repos?: string[]
  responsable_de?: string[]
  no_es_responsable_de?: string[]
  si_necesita_otro_dominio?: string
  [key: string]: unknown
}

export interface Principle {
  id?: string
  summary?: string
  severidad?: string
  verificacion?: string
  como_se_verifica?: string
  rationale?: string
  excepciones?: string
  status?: string
  [key: string]: unknown
}

export interface ConstitutionFile {
  file: string
  domains: Domain[]
  principles: Principle[]
}

/** Throws on unparseable YAML so the caller reports it instead of skipping silently. */
export function loadConstitution(dir: string): ConstitutionFile[] {
  return findYamlFiles(dir).map((file) => {
    const doc = (yaml.load(readFileSync(file, 'utf-8')) ?? {}) as {
      dominios?: unknown
      principios?: unknown
    }
    return {
      file,
      domains: Array.isArray(doc.dominios) ? (doc.dominios as Domain[]) : [],
      principles: Array.isArray(doc.principios) ? (doc.principios as Principle[]) : [],
    }
  })
}

const textList = (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.trim() !== '')

export function validateConstitution(
  files: ConstitutionFile[],
  opts: { knownRepos?: Set<string> } = {}
): CheckResult {
  const errors: string[] = []
  const warnings: string[] = []
  const seenDomains = new Set<string>()
  const seenPrinciples = new Set<string>()

  for (const { file, domains, principles } of files) {
    if (domains.length === 0 && principles.length === 0) {
      errors.push(`${file}: no tiene lista "dominios" ni "principios"`)
    }

    domains.forEach((d, i) => {
      const label = `${file}: ${d.id ?? `dominios[${i}]`}`
      for (const field of DOMAIN_REQUIRED) {
        if (!d[field]) errors.push(`${label}: falta campo obligatorio "${field}"`)
      }
      if (d.id) {
        if (!DOMAIN_ID_PATTERN.test(d.id)) errors.push(`${label}: ID en minúsculas, sin espacios`)
        if (seenDomains.has(d.id)) errors.push(`${label}: ID duplicado`)
        seenDomains.add(d.id)
      }
      if (d.repos !== undefined && !textList(d.repos))
        errors.push(`${label}: "repos" debe ser una lista no vacía`)
      if (d.responsable_de !== undefined && !textList(d.responsable_de)) {
        errors.push(`${label}: "responsable_de" debe ser una lista no vacía`)
      }
      if (d.no_es_responsable_de !== undefined && !Array.isArray(d.no_es_responsable_de)) {
        errors.push(`${label}: "no_es_responsable_de" debe ser una lista`)
      }
      if (opts.knownRepos && Array.isArray(d.repos)) {
        for (const repo of d.repos) {
          if (!opts.knownRepos.has(repo))
            errors.push(`${label}: repo "${repo}" no está en el catálogo`)
        }
      }
    })

    principles.forEach((p, i) => {
      const label = `${file}: ${p.id ?? `principios[${i}]`}`
      for (const field of PRINCIPLE_REQUIRED) {
        if (!p[field]) errors.push(`${label}: falta campo obligatorio "${field}"`)
      }
      if (p.id) {
        if (!PRINCIPLE_ID_PATTERN.test(p.id))
          errors.push(`${label}: ID no cumple formato CONST-NNN`)
        if (seenPrinciples.has(p.id)) errors.push(`${label}: ID duplicado`)
        seenPrinciples.add(p.id)
      }
      if (p.severidad && !(PRINCIPLE_SEVERITIES as readonly string[]).includes(p.severidad)) {
        errors.push(
          `${label}: severidad "${p.severidad}" no es válida (${PRINCIPLE_SEVERITIES.join(', ')})`
        )
      }
      if (p.verificacion && !(VERIFICATIONS as readonly string[]).includes(p.verificacion)) {
        errors.push(
          `${label}: verificacion "${p.verificacion}" no es válida (${VERIFICATIONS.join(', ')})`
        )
      }
      if (p.status && !(PRINCIPLE_STATUSES as readonly string[]).includes(p.status)) {
        errors.push(
          `${label}: status "${p.status}" no es válido (${PRINCIPLE_STATUSES.join(', ')})`
        )
      }
      if (!p.rationale)
        warnings.push(`${label}: sin "rationale"; si nadie lo sabe: "heredado, sin documentar"`)
    })
  }
  return { errors, warnings }
}
