import { z } from 'zod'
import { commonsImageUrl } from './artwork-source.js'

export const qidSchema = z.string().regex(/^Q[1-9]\d{0,15}$/)
export const wikiLanguageSchema = z.enum(['en', 'ko'])
const name = z.string().trim().min(1).max(160)
const aliases = z.array(name).max(30)
export const wikimediaArticleSchema = z.object({
  language: wikiLanguageSchema, title: z.string().min(1).max(300), revision: z.number().int().positive(),
})

export const artworkCreditSchema = z.object({
  fileUrl: z.url().refine((value) => value.startsWith('https://commons.wikimedia.org/wiki/File:')),
  author: z.string().trim().min(1).max(350),
  license: z.string().trim().min(1).max(80),
  licenseUrl: z.url().refine((value) => value.startsWith('https://creativecommons.org/')).nullable(),
})

export const wikimediaCastSchema = z.object({
  qid: qidSchema, name: z.string().trim().min(1).max(120), aliases,
  characterName: z.string().max(120),
  role: z.enum(['Lead', 'Supporting', 'Cameo', 'Cast']),
  billingOrder: z.number().int().nonnegative(),
  photo: z.object({ url: z.string().refine((value) => commonsImageUrl(value)?.href === value), credit: artworkCreditSchema }).nullable(),
})

export const wikimediaPreviewSchema = z.object({
  source: z.literal('wikimedia'),
  qid: qidSchema, name, aliases, type: z.enum(['series', 'movie']),
  year: z.number().int().min(1900).max(2100).nullable(),
  episodesTotal: z.number().int().positive().nullable(),
  articles: z.array(wikimediaArticleSchema).max(2),
  warnings: z.array(z.string()).max(6),
  cast: z.array(wikimediaCastSchema).max(100),
})

export type WikiLanguage = z.infer<typeof wikiLanguageSchema>
export type WikimediaArticle = z.infer<typeof wikimediaArticleSchema>
export type ArtworkCredit = z.infer<typeof artworkCreditSchema>
export type WikimediaCast = z.infer<typeof wikimediaCastSchema>
export type WikimediaPreview = z.infer<typeof wikimediaPreviewSchema>
