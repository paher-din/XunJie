import type { Migration } from '@xunjie/storage';

// Source bindings follow the current originals. This view contains no copied text, and is never exported to a school.
export const pdfIndexMigration: Migration = { version: 40, name: 'device-pdf-page-index', sql: `
CREATE VIEW pdf_index_sources AS
  SELECT concat_ws('/', coalesce(a.space_environment_id,s.space_environment_id),coalesce(a.space_id,s.space_id),
      coalesce(a.principal_id,s.principal_id),coalesce(a.body->'identity'->>'kind',s.identity_kind)) AS subject,
    coalesce(d.activity_id,d.session_id) AS scope_id,
    CASE WHEN d.activity_id IS NULL THEN 'session' ELSE 'workspace' END AS scope_kind,
    'document/' || d.document_id AS source, d.body->>'sha256' AS sha, (d.body->>'byteLength')::bigint AS bytes,
    coalesce(d.resource_id,d.document_id) AS original, d.body->>'name' AS title
  FROM pdf_documents d LEFT JOIN activities a ON a.id=d.activity_id
    LEFT JOIN agent_session_directory s ON s.session_id=d.session_id
  WHERE d.body->>'removedAt' IS NULL AND
    ((a.id IS NOT NULL AND a.body->>'purpose' IS DISTINCT FROM 'preview')
      OR (s.session_id IS NOT NULL AND s.body->>'deleted'='false' AND s.body->>'scenario'<>'teacher-assistant'))
    AND NOT EXISTS(SELECT 1 FROM study_copy_sources h JOIN study_copy_cache denied ON denied.scope_key=h.scope_key
      AND denied.cache_key='pdf-index-denied/' || h.activity_id WHERE h.activity_id=coalesce(d.activity_id,s.workspace_activity_id))
    AND (d.body->'courseSource' IS NULL OR (d.body->'courseSource'->>'releaseId'=a.body->'course'->>'releaseId'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(a.body->'course'->'materials') m
        WHERE m->>'materialId'=d.body->'courseSource'->>'materialId' AND m->>'sha256'=d.body->>'sha256')))
  UNION ALL
  SELECT concat_ws('/',a.space_environment_id,a.space_id,a.principal_id,a.body->'identity'->>'kind'),
    a.id,'workspace','course/' || (r.value->>'releaseId') || '/' || (m->>'materialId'),
    m->>'sha256',(m->>'byteLength')::bigint,c.resource_id,m->>'title'
  FROM activities a JOIN study_copy_sources s ON s.activity_id=a.id
    AND s.source_activity->'course'->>'associationId'=a.body->'course'->>'associationId'
    AND s.source_activity->'course'->>'contentDigest'=a.body->'course'->>'contentDigest'
    JOIN study_copy_cache r ON r.scope_key=s.scope_key AND r.cache_key='releases/' || (a.body->'course'->>'releaseId')
    AND r.value->>'releaseId'=a.body->'course'->>'releaseId' AND r.value->>'contentDigest'=a.body->'course'->>'contentDigest'
    AND r.value->>'courseId'=a.body->'course'->>'courseId' AND r.value->>'taskId'=a.body->'course'->>'taskId'
    CROSS JOIN LATERAL jsonb_array_elements(a.body->'course'->'materials') m
    LEFT JOIN study_copy_cache c ON c.scope_key=s.scope_key AND c.cache_key=r.cache_key || '/materials/' || (m->>'materialId')
      AND c.value->>'materialId'=m->>'materialId' AND c.value->>'sha256'=m->>'sha256'
      AND c.value->>'byteLength'=m->>'byteLength' AND c.value->>'mediaType'=m->>'mediaType'
  WHERE a.body->>'purpose' IS DISTINCT FROM 'preview' AND lower(trim(split_part(m->>'mediaType',';',1)))='application/pdf'
    AND r.value->'materials' @> jsonb_build_array(m)
    AND NOT EXISTS(SELECT 1 FROM study_copy_cache denied WHERE denied.scope_key=s.scope_key AND denied.cache_key='pdf-index-denied/' || a.id);
CREATE TABLE pdf_index_files(subject text NOT NULL,sha text NOT NULL,extractor text NOT NULL,
  pages integer NOT NULL CHECK(pages BETWEEN 0 AND 200),reason text,attempts integer NOT NULL DEFAULT 1,active_model text,
  PRIMARY KEY(subject,sha,extractor));
CREATE TABLE pdf_index_pages(subject text NOT NULL,sha text NOT NULL,extractor text NOT NULL,page integer NOT NULL CHECK(page BETWEEN 1 AND 200),
  native_text text NOT NULL,needs_ocr boolean NOT NULL,reason text,attempts integer NOT NULL DEFAULT 1,
  PRIMARY KEY(subject,sha,extractor,page), FOREIGN KEY(subject,sha,extractor) REFERENCES pdf_index_files ON DELETE CASCADE);
CREATE TABLE pdf_index_ocr(subject text NOT NULL,sha text NOT NULL,extractor text NOT NULL,page integer NOT NULL,model text NOT NULL,
  ocr_text text NOT NULL,reason text,attempts integer NOT NULL DEFAULT 1,
  PRIMARY KEY(subject,sha,extractor,page,model), FOREIGN KEY(subject,sha,extractor,page) REFERENCES pdf_index_pages ON DELETE CASCADE);

CREATE FUNCTION pdf_index_collect() RETURNS trigger LANGUAGE plpgsql AS $collect$
DECLARE who jsonb; owner_key text; old_sha text;
BEGIN
  IF TG_OP='INSERT' THEN
    who=NEW.identity;
  ELSIF TG_TABLE_NAME='pdf_documents' THEN
    IF TG_OP='UPDATE' AND (OLD.body->'removedAt',OLD.body->'sha256') IS NOT DISTINCT FROM
      (NEW.body->'removedAt',NEW.body->'sha256') THEN RETURN NULL; END IF;
    old_sha=OLD.body->>'sha256';
    IF OLD.activity_id IS NOT NULL THEN SELECT body->'identity' INTO who FROM activities WHERE id=OLD.activity_id;
    ELSE SELECT body->'identity' INTO who FROM agent_session_directory WHERE session_id=OLD.session_id; END IF;
  ELSIF TG_TABLE_NAME='activities' THEN
    IF TG_OP='UPDATE' AND (OLD.body->'course',OLD.body->'purpose') IS NOT DISTINCT FROM
      (NEW.body->'course',NEW.body->'purpose') THEN RETURN NULL; END IF;
    who=OLD.body->'identity';
  ELSIF TG_TABLE_NAME='agent_session_directory' THEN
    IF TG_OP='UPDATE' AND OLD.body->'deleted' IS NOT DISTINCT FROM NEW.body->'deleted' THEN RETURN NULL; END IF;
    who=OLD.body->'identity';
  ELSIF TG_TABLE_NAME='study_copy_sources' THEN
    who=OLD.source_activity->'identity';
  ELSE
    IF OLD.cache_key !~ '^releases/[^/]+(/materials/[^/]+)?$' THEN RETURN NULL; END IF;
    IF TG_OP='UPDATE' AND OLD.resource_id IS NOT DISTINCT FROM NEW.resource_id AND OLD.value=NEW.value THEN RETURN NULL; END IF;
    who=OLD.identity;
    old_sha=OLD.value->>'sha256';
  END IF;
  owner_key=concat_ws('/',who->>'environmentId',who->>'spaceId',who->>'principalId',who->>'kind');
  IF EXISTS(SELECT 1 FROM pdf_index_files WHERE subject=owner_key) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pdf-index-gc/' || owner_key,0));
    DELETE FROM pdf_index_files f WHERE f.subject=owner_key AND (old_sha IS NULL OR f.sha=old_sha)
      AND NOT EXISTS(SELECT 1 FROM pdf_index_sources v WHERE v.sha=f.sha AND v.subject=f.subject AND v.original IS NOT NULL);
  END IF;
  RETURN NULL;
END $collect$;
CREATE CONSTRAINT TRIGGER pdf_index_remove AFTER DELETE OR UPDATE OF body ON pdf_documents
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pdf_index_collect();
CREATE CONSTRAINT TRIGGER pdf_index_retire AFTER DELETE OR UPDATE OF body ON agent_session_directory
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pdf_index_collect();
CREATE CONSTRAINT TRIGGER pdf_index_rebind AFTER DELETE OR UPDATE OF body ON activities
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pdf_index_collect();
CREATE CONSTRAINT TRIGGER pdf_index_release AFTER DELETE OR UPDATE OF source_activity ON study_copy_sources
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pdf_index_collect();
CREATE CONSTRAINT TRIGGER pdf_index_deny AFTER INSERT ON study_copy_cache
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.cache_key LIKE 'pdf-index-denied/%') EXECUTE FUNCTION pdf_index_collect();
CREATE CONSTRAINT TRIGGER pdf_index_evict AFTER DELETE OR UPDATE OF resource_id,value ON study_copy_cache
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pdf_index_collect();
` };
