import { createHash } from 'node:crypto';
import { StorageError } from '@xunjie/storage';
import type { OwnedStorage } from '@xunjie/storage';
import type { MaterialScopeInput, MaterialSearchSelection } from '@xunjie/contracts/session-materials';
import { pdfPageHit } from './pdf-search-text.js';
import type { createPdfIndexStore } from './pdf-index-store.js';
import type { MaterialScope } from '@xunjie/contracts/session-materials';
import type { IndexedPdfResult, PdfSearchGrant } from '@xunjie/contracts/personal-materials';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { LearningActivity } from '@xunjie/contracts/learning-data';
import type { CourseBindingAuthority } from '@xunjie/contracts/courses';
import { materialSearchInputSchema, materialSearchResultSchema, materialSearchScopeSchema, PERSONAL_MATERIAL_LIMITS, type MaterialSearchMatch,
  type MaterialSearchResult, type MaterialSearchSourceState, type MaterialSourceRef } from '@xunjie/contracts/personal-materials';
import type { PdfMaterials } from './pdf-materials.js';
import type { PersonalMaterials } from './personal-materials.js';
import { createMaterialScopeAccess, materialHasScope, normalizeMaterialScope, type MaterialScopeOptions } from './session-materials.js';

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const textMedia = (mediaType: string) => {
  const type = mediaType.toLowerCase().split(';')[0]!.trim();
  return type.startsWith('text/') || type === 'application/json' || type === 'application/xml';
};
const normalize = (value: string) => value.toLocaleLowerCase();
const sourceFailure = (error: unknown, detail: string): [MaterialSearchSourceState['state'], string] => {
  const code = (error as { code?: unknown })?.code;
  if (code === 'forbidden' || code === 'identity-conflict') return ['no-access', `${detail}：无访问资格`];
  if (code === 'missing') return ['missing', `${detail}：来源缺失`];
  return ['partial-failure', `${detail}：读取失败`];
};
const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;
const excerpt = (text: string, index: number, length: number) => text.slice(Math.max(0, index - 120), Math.min(text.length, index + length + 120))
  .replace(/\s+/g, ' ').trim().slice(0, 500);

/**
 * The unified search owner. It authorizes every source before naming it, and returns only
 * fixed-version snippets with their actual read method and coverage.
 */
export type { MaterialSearchSelection } from '@xunjie/contracts/session-materials';
export interface SearchOwner<S extends MaterialScopeInput> {
  search(identity: SpaceIdentity, scope: S, value: unknown, selection?: MaterialSearchSelection): Promise<MaterialSearchResult>;
}
export type PdfPageLookup = ReturnType<typeof createPdfIndexStore>['lookup'];
export type IndexedMaterialReader = (identity: SpaceIdentity, scope: MaterialScope, grant: PdfSearchGrant, query: string) => Promise<IndexedPdfResult | null>;

/** Transport sends a fixed reading identity. Only its owner derives the actual permitted pages. */
export function createIndexedMaterialReader(lookup: PdfPageLookup, reading: PdfMaterials['reading']): IndexedMaterialReader {
  return async (identity, scope, grant, query) => {
    let pages: number[] | undefined;
    if (grant.kind === 'reading') {
      const fixed = await reading(identity, scope, grant.readingId);
      if (!fixed || !materialHasScope(fixed, scope) || fixed.readingId !== grant.readingId
        || fixed.documentId !== grant.documentId || fixed.documentSha256 !== grant.sha256) throw new StorageError('forbidden');
      if (fixed.region) return null;
      pages = fixed.pages.filter(p => p.state === 'ready' && fixed.requestedPages.includes(p.page)
        && (!grant.pages || grant.pages.includes(p.page))).map(p => p.page);
    }
    const source = grant.kind === 'course' ? 'course/' + grant.releaseId + '/' + grant.materialId : 'document/' + grant.documentId;
    try { return await lookup({ identity, scope }, source, grant.sha256, query, pages); }
    catch (error) { if ((error as { code?: string }).code === 'missing') return null; throw error; }
  };
}
interface WorkspaceSearchOptions {
  library?(identity: SpaceIdentity, activityId: string): Promise<MaterialSearchSelection>;
  indexedPages?: IndexedMaterialReader;
  open(identity: SpaceIdentity, activityId: string): Promise<LearningActivity>;
  courses?: Pick<CourseBindingAuthority, 'readMaterial'>;
  pdf?: Pick<PdfMaterials<string>, 'reading'> & Partial<Pick<PdfMaterials<string>, 'document'>>;
  personal?: Pick<PersonalMaterials<string>, 'original'>;
}
interface ScopedSearchOptions extends MaterialScopeOptions {
  indexedPages?: IndexedMaterialReader;
  storage: OwnedStorage;
  courses?: Pick<CourseBindingAuthority, 'readMaterial'>;
  pdf?: Pick<PdfMaterials, 'reading'> & Partial<Pick<PdfMaterials, 'document'>>;
  personal?: Pick<PersonalMaterials, 'original'>;
}
export function createMaterialSearch(options: WorkspaceSearchOptions): SearchOwner<string> & {
  library(identity: SpaceIdentity, activityId: string, query: string): Promise<MaterialSearchResult>;
};
export function createMaterialSearch(options: ScopedSearchOptions): SearchOwner<MaterialScopeInput>;
export function createMaterialSearch(options: WorkspaceSearchOptions | ScopedSearchOptions) {
  async function search(identity: SpaceIdentity, scopeInput: MaterialScopeInput, value: unknown, selection: MaterialSearchSelection = {}, catalogue = false): Promise<MaterialSearchResult> {
    const input = materialSearchInputSchema.parse(value);
    const scope = normalizeMaterialScope(scopeInput);
    let activity: LearningActivity | undefined;
    if ('openScope' in options) activity = (await createMaterialScopeAccess(options.storage, options).open(identity, scope)).activity;
    else {
      if (scope.kind !== 'workspace') throw new StorageError('forbidden');
      activity = await options.open(identity, scope.activityId);
      if (activity.activityId !== scope.activityId || activity.identity.environmentId !== identity.environmentId
        || activity.identity.spaceId !== identity.spaceId || activity.identity.principalId !== identity.principalId
        || activity.identity.kind !== identity.kind) throw new StorageError('forbidden');
    }
    // A caller that omits an explicit source list gets the current draft selection; an explicit
    // empty list remains an intentional empty scope. The effective scope is recorded below.
    const personalIds = input.scope.personalMaterialIds ?? (selection.personalReferences ?? [])
      .flatMap(reference => reference.source.kind === 'personal-material' ? [reference.source.materialId] : []);
    const pdfIds = input.scope.pdfReferenceIds ?? (selection.pdfReferences ?? [])
      .flatMap(reference => reference.source.kind === 'pdf' ? [reference.source.readingId] : []);
    const grantedDocuments = selection.pdfDocuments ?? [];
    const documentIds = input.scope.pdfDocumentIds ?? grantedDocuments.map(doc => doc.documentId);
    const effectiveScope = catalogue ? input.scope : materialSearchScopeSchema.parse({ ...input.scope,
      ...(personalIds === undefined ? {} : { personalMaterialIds: [...new Set(personalIds)] }),
      ...(input.scope.pdfDocumentIds !== undefined || grantedDocuments.length ? { pdfDocumentIds: [...new Set(documentIds)] } : {}),
      ...(pdfIds === undefined ? {} : { pdfReferenceIds: [...new Set(pdfIds)] }) });
    const matches: MaterialSearchMatch[] = [], sources: MaterialSearchSourceState[] = [];
    let truncated = false, searchedChars = 0, searched = 0, excluded = 0, total = 0;
    const kinds = new Set<MaterialSearchResult['coverage']['kinds'][number]>();
    const add = (source: MaterialSourceRef | undefined, state: MaterialSearchSourceState['state'], text: string | undefined,
      detail?: string, readMethod: MaterialSearchMatch['readMethod'] = 'stored-text') => {
      total += 1;
      const hasText = text !== undefined && text.trim().length > 0;
      const effectiveState = text !== undefined && !hasText ? 'no-text' : state;
      if (hasText) { searched += 1; searchedChars += text!.length; if (source) kinds.add(source.kind); }
      sources.push({ ...(source ? { source } : {}), state: effectiveState,
        ...(detail ? { detail } : {}), ...(text !== undefined ? { searchedChars: text.length } : {}) });
      if (!hasText) return;
      const haystack = normalize(text), needle = normalize(input.query);
      let from = 0, retained = 0;
      while (retained < PERSONAL_MATERIAL_LIMITS.searchMatches) {
        const index = haystack.indexOf(needle, from);
        if (index < 0) break;
        matches.push({ source: source!, locator: { line: lineAt(text, index), start: index, end: index + input.query.length }, excerpt: excerpt(text, index, input.query.length), readMethod });
        retained++;
        from = index + Math.max(1, needle.length);
      }
      if (retained === PERSONAL_MATERIAL_LIMITS.searchMatches && haystack.indexOf(needle, from) >= 0) truncated = true;
    };
    const pdfMatches: MaterialSearchMatch[] = [];
    function addPdf(source: MaterialSourceRef, result: IndexedPdfResult) {
      const pages = result.coverage;
      total++;
      if (pages.searchedPages) { searched++; searchedChars += result.searchedChars; kinds.add(source.kind); }
      const partial = pages.failedPages > 0 || pages.pendingPages !== 0;
      const incomplete = pages.failedPages ? 'partial-failure' : pages.searchedPages ? 'partial' : 'not-indexed';
      sources.push({ source, pages, searchedChars: result.searchedChars,
        state: partial ? incomplete : result.searchedChars ? 'searched' : 'no-text',
        ...(partial ? { detail: '搜索仅覆盖已可读取的页面' } : {}) });
      for (const hit of result.hits) pdfMatches.push({ source, locator: { page: hit.page, start: hit.start, end: hit.end },
        excerpt: hit.excerpt, occurrences: hit.occurrences, readMethod: hit.origin === 'ocr' ? 'ocr-pdf-text' : 'native-pdf-text' });
    }
    const indexed = (grant: PdfSearchGrant) => options.indexedPages?.(identity, scope, grant, input.query);
    // Course materials: the course release is the authority; a failed read is reported without a title.
    if (input.scope.courseMaterials && !activity?.course) {
      if (!catalogue) sources.push({ state: 'no-access', detail: '当前活动不属于课程，未搜索课程材料' });
    } else if (input.scope.courseMaterials && activity?.course) {
      for (const material of activity.course.materials) {
        if (material.mediaType.toLowerCase().split(';')[0]!.trim() === 'application/pdf') {
          try {
            const result = await indexed({ kind: 'course', materialId: material.materialId, releaseId: activity.course.releaseId, sha256: material.sha256 });
            if (result) addPdf({ kind: 'course-material', id: material.materialId, version: material.sha256, sha256: material.sha256,
              label: material.title, releaseId: activity.course.releaseId, materialId: material.materialId }, result);
            else add(undefined, 'not-indexed', undefined, '课程 PDF 暂无可用的本机页索引');
          } catch (error) { const [state, detail] = sourceFailure(error, '课程 PDF 不可读取'); add(undefined, state, undefined, detail); }
          continue;
        }
        if (!textMedia(material.mediaType)) { add(undefined, 'no-text', undefined, '材料不是可检索文本'); continue; }
        try {
          if (!options.courses?.readMaterial) throw new StorageError('unavailable');
          const fixed = await options.courses.readMaterial(identity, activity.course.releaseId, material.materialId);
          if (fixed.materialId !== material.materialId || fixed.sha256 !== material.sha256
            || fixed.byteLength !== material.byteLength) throw new StorageError('identity-conflict');
          const bytes = Buffer.from(fixed.contentBase64, 'base64');
          if (digest(bytes) !== material.sha256 || bytes.length !== material.byteLength) throw new StorageError('corrupt');
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          add({ kind: 'course-material', id: material.materialId, version: material.sha256, sha256: material.sha256,
            label: material.title, releaseId: activity.course.releaseId, materialId: material.materialId }, 'searched', text);
        } catch (error) { const [state, detail] = sourceFailure(error, '材料当前不可读取'); add(undefined, state, undefined, detail); }
      }
    }
    // Personal notes: selection pins the exact version/digest. Same names never select by name.
    if (personalIds?.length && options.personal) {
      const seen = new Set<string>();
      for (const reference of selection.personalReferences ?? []) {
        if (reference.source.kind !== 'personal-material' || !personalIds.includes(reference.source.materialId)) continue;
        const key = reference.source.materialId + ':' + reference.source.version;
        if (seen.has(key)) continue; seen.add(key);
        try {
          if (!materialHasScope(reference.source, scope)) throw new StorageError('identity-conflict');
          const fixed = await (options.personal as Pick<PersonalMaterials, 'original'>).original(identity, scopeInput, reference.source.materialId, reference.source.version);
          if (!materialHasScope(fixed.material, scope) || fixed.material.materialId !== reference.source.materialId
            || fixed.version.version !== reference.source.version || fixed.version.materialId !== reference.source.materialId
            || fixed.version.sha256 !== reference.source.sha256) throw new StorageError('identity-conflict');
          if (fixed.material.removedAt) throw new StorageError('forbidden');
          add({ kind: 'personal-material', id: reference.source.materialId, materialId: reference.source.materialId, version: String(fixed.version.version),
            sha256: fixed.version.sha256, label: fixed.version.name, ...(scope.kind === 'session' ? { scope } : {}) }, 'searched', fixed.text);
        } catch (error) { const [state, detail] = sourceFailure(error, '个人材料版本不可读取'); add(undefined, state, undefined, detail); }
      }
      const seenIds = new Set([...seen].map(key => key.slice(0, key.lastIndexOf(':'))));
      for (const id of personalIds) if (!seenIds.has(id)) {
        excluded += 1; add(undefined, 'missing', undefined, '所选个人材料不在本次草稿的固定引用中');
      }
    }
    // A document filter cannot turn a reading-only grant into a whole-document grant.
    for (const id of new Set(documentIds)) {
      const grant = grantedDocuments.find(doc => doc.documentId === id);
      if (!grant || !options.pdf?.document) { excluded++; add(undefined, 'no-access', undefined, '当前范围未授权整份 PDF'); continue; }
      try {
        const doc = await (options.pdf as Pick<PdfMaterials, 'document'>).document(identity, scopeInput, id);
        if (!materialHasScope(doc, scope) || doc.removedAt || doc.courseSource || doc.documentId !== id || doc.sha256 !== grant.sha256)
          throw new StorageError('forbidden');
        const source: MaterialSourceRef = { kind: 'pdf', id, documentId: id, sha256: doc.sha256, version: doc.sha256,
          label: doc.name, ...(scope.kind === 'session' ? { scope } : {}) };
        const result = await indexed({ kind: 'document', ...grant });
        if (result) addPdf(source, result);
        else add(source, 'not-indexed', undefined, '个人 PDF 暂无可用的本机页索引');
      } catch (error) { const [state, detail] = sourceFailure(error, '个人 PDF 不可读取'); add(undefined, state, undefined, detail); }
    }
    // Old readings retain their immutable native text and can also use indexed text on exactly the same pages.
    if (pdfIds?.length && options.pdf) {
      const seen = new Set<string>();
      for (const reference of selection.pdfReferences ?? []) {
        if (reference.source.kind !== 'pdf' || !pdfIds.includes(reference.source.readingId)) continue;
        const readingId = reference.source.readingId;
        if (seen.has(readingId)) continue; seen.add(readingId);
        try {
          if (!materialHasScope(reference.source, scope)) throw new StorageError('identity-conflict');
          const reading = await (options.pdf as Pick<PdfMaterials, 'reading'>).reading(identity, scopeInput, readingId);
          if (!reading || !materialHasScope(reading, scope) || reading.readingId !== readingId || reading.documentId !== reference.source.documentId
            || reading.documentSha256 !== reference.source.documentSha256) throw new StorageError('identity-conflict');
          const source: MaterialSourceRef = { kind: 'pdf', id: readingId, version: reading.documentSha256,
            sha256: reading.documentSha256, label: reading.documentName, documentId: reading.documentId, readingId,
            ...(scope.kind === 'session' ? { scope } : {}) };
          if ('range' in reference && (reference.range.kind !== 'semantic' || reference.range.typeId !== 'pdf-pages')) {
            add(source, 'not-indexed', undefined, '当前引用未授权整页检索'); continue;
          }
          const target = 'range' in reference && reference.range.kind === 'semantic'
            ? reference.range.target as { pages?: unknown; region?: unknown } : undefined;
          if (reading.region || target?.region) { add(source, 'not-indexed', undefined, '该引用仅授权选区，暂无选区文字索引'); continue; }
          const allowed = reading.requestedPages.filter(n => !target || Array.isArray(target.pages) && target.pages.includes(n));
          const ready = reading.pages.filter(p => p.state === 'ready' && allowed.includes(p.page));
          const result = await indexed({ kind: 'reading', documentId: reading.documentId, sha256: reading.documentSha256,
            readingId, pages: ready.map(p => p.page) });
          const hits = new Map((result?.hits ?? []).map(hit => [hit.page, hit]));
          let chars = result?.searchedChars ?? 0;
          const searchedPages = new Set(result?.searchablePageNumbers ?? []);
          for (const page of ready) {
            if (!searchedPages.has(page.page) && page.text) { chars += page.text.length; searchedPages.add(page.page); }
            if (hits.has(page.page)) continue;
            const hit = pdfPageHit(page.page, input.query, page.text);
            if (hit) hits.set(page.page, hit);
          }
          const failedPages = allowed.length - ready.length + (result?.coverage.failedPages ?? 0);
          const completedPages = result?.coverage.completedPages ?? ready.filter(p => p.text).length;
          addPdf(source, { hits: [...hits.values()], searchedChars: chars, coverage: { totalPages: allowed.length,
            searchedPages: searchedPages.size, completedPages, failedPages, pendingPages: Math.max(0, allowed.length - completedPages - failedPages) } });
        } catch (error) { const [state, detail] = sourceFailure(error, 'PDF 引用不可读取'); add(undefined, state, undefined, detail); }
      }
      for (const id of pdfIds) if (!seen.has(id)) {
        excluded += 1; add(undefined, 'missing', undefined, '所选 PDF 不在本次草稿的固定引用中');
      }
    }
    // Skill attachments: only selected, non-disabled skills; inert data is read from the skill owner.
    if (input.scope.skillAttachments && selection.skillRead && selection.skillState) {
      const explicitSkills = selection.skillReferences
        ? new Set(selection.skillReferences.map(reference => `${reference.skillId}:${reference.version}`)) : null;
      for (const skill of selection.skillState.catalog) {
        if (!skill.selected || skill.disabled || skill.unavailable) continue;
        if (explicitSkills && !explicitSkills.has(`${skill.skillId}:${skill.version}`)) continue;
        for (const attachment of skill.attachments) {
          if (attachment.encoding !== 'utf8' || !textMedia(attachment.mediaType)) continue;
          if (attachment.byteLength > 512 * 1024) { add({ kind: 'skill-attachment', id: `${skill.skillId}:${attachment.path}`,
            version: String(skill.version), sha256: attachment.digest, label: `${skill.name} · ${attachment.path}`,
            skillId: skill.skillId, path: attachment.path }, 'not-indexed', undefined, '附件过大，未建立检索'); continue; }
          try {
            const fixed = await selection.skillRead(skill.skillId, skill.version, attachment.path);
            if (fixed.digest !== attachment.digest) throw new StorageError('identity-conflict');
            add({ kind: 'skill-attachment', id: `${skill.skillId}:${attachment.path}`, version: String(skill.version),
              sha256: attachment.digest, label: `${skill.name} · ${attachment.path}`, skillId: skill.skillId, path: attachment.path },
            'searched', fixed.content, undefined, 'skill-text-attachment');
          } catch (error) { const [state, detail] = sourceFailure(error, 'Skill 附件不可读取'); add(undefined, state, undefined, detail); }
        }
      }
    }
    const titleHit = (m: MaterialSearchMatch) => Number(normalize(m.source.label ?? '').includes(normalize(input.query)));
    const order = new Map(sources.map((s, i) => [s.source, i]));
    const rank = (a: MaterialSearchMatch, b: MaterialSearchMatch) => titleHit(b) - titleHit(a) || (b.occurrences ?? 1) - (a.occurrences ?? 1)
      || order.get(a.source)! - order.get(b.source)! || (a.locator.page ?? 0) - (b.locator.page ?? 0);
    pdfMatches.sort(rank);
    const pageKeys = new Set<string>();
    const uniquePages = pdfMatches.filter(m => {
      const key = [m.source.kind, m.source.documentId ?? m.source.materialId, m.source.version, m.locator.page].join('/');
      if (pageKeys.has(key)) return false;
      pageKeys.add(key); return true;
    });
    for (const match of uniquePages) matches.push(match);
    matches.sort(rank);
    if (matches.length > PERSONAL_MATERIAL_LIMITS.searchMatches) { matches.length = PERSONAL_MATERIAL_LIMITS.searchMatches; truncated = true; }
    if (searched > 0 && matches.length === 0)
      sources.push({ state: 'no-hit', detail: `已查范围内未找到匹配（${searched} 个来源）` });
    else if (searched === 0 && total === 0)
      sources.push({ state: 'no-access', detail: '本次范围没有可检索的来源' });
    const pageCounts = sources.flatMap(s => s.pages ?? []);
    const sum = (key: 'totalPages' | 'pendingPages') => pageCounts.some(p => p[key] === null)
      ? null : pageCounts.reduce((n, p) => n + p[key]!, 0);
    const pdfPages = { totalPages: sum('totalPages'), pendingPages: sum('pendingPages'),
      searchedPages: pageCounts.reduce((n, p) => n + p.searchedPages, 0),
      completedPages: pageCounts.reduce((n, p) => n + p.completedPages, 0),
      failedPages: pageCounts.reduce((n, p) => n + p.failedPages, 0) };
    return materialSearchResultSchema.parse({ query: input.query, scope: effectiveScope, matches, sources: sources.slice(0, 200), ...(sources.length > 200 ? { sourcesTruncated: true } : {}),
      coverage: { ...(pageCounts.length ? { pdfPages } : {}), sourceCount: total, searchedSourceCount: searched, excludedSourceCount: excluded, searchedChars,
        kinds: [...kinds] }, truncated });
  }
  async function library(identity: SpaceIdentity, activityId: string, query: string) {
    if (!('library' in options) || !options.library) throw new StorageError('unavailable');
    const selection = await options.library(identity, activityId);
    return search(identity, activityId, { query, scope: { courseMaterials: true, skillAttachments: false } }, selection, true);
  }
  return { search, library };
}
