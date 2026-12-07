import type { ArtworkCredit, WikimediaArticle } from '../../server/wikimedia-types'

export function WikimediaSources({ qid, articles = [] }: { qid: string; articles?: WikimediaArticle[] }) {
  return <span className="source-links">
    <a href={`https://www.wikidata.org/wiki/${qid}`} target="_blank" rel="noreferrer">Wikidata</a>
    {articles.map((article) => <a key={article.language} title={article.title} href={`https://${article.language}.wikipedia.org/w/index.php?oldid=${article.revision}`} target="_blank" rel="noreferrer">
      {article.language === 'en' ? 'English Wikipedia' : '한국어 위키백과'}
    </a>)}
  </span>
}

export function CommonsCredit({ credit }: { credit: ArtworkCredit }) {
  return <small className="commons-credit">
    <a href={credit.fileUrl} target="_blank" rel="noreferrer">{credit.author} · Wikimedia Commons</a>
    {' · '}{credit.licenseUrl ? <a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license}</a> : credit.license}
  </small>
}
