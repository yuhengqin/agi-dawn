// Body retries and content diagnostics. No model, event or report work is reachable here.
import {z} from "zod";
import {identityKeyForUrl} from "../lib/url.ts";
import {sql} from "../db.ts";
import {audit,auditHistory} from "../audit.ts";
import type {AdminJobResult} from "@agidawn/contracts/admin";
import {requestProcessing} from "../jobs/content.ts";
export async function rerun(id:string,step:"extract",requestId:string,actor:string):Promise<AdminJobResult|null>{
  z.literal("extract").parse(step);z.string().regex(/^[\w-]{8,80}$/).parse(requestId);
  return sql.begin(async tx=>{
    if(!(await tx`SELECT 1 FROM articles WHERE id=${id} AND deleted_at IS NULL FOR UPDATE`).length)return null;
    const [prior]=await tx`SELECT after FROM audit_log WHERE subject=${"content:"+id} AND action='content.rerun' AND request_id=${requestId} AND actor=${actor} ORDER BY id LIMIT 1`;
    if(prior){
      const {jobId,status}=prior.after;
      if(jobId)return {jobId,status:"queued"};
      return {jobId:null,status:status==="skipped"||status==="existing"?status:"unknown"};
    }
    const result=await requestProcessing(id,{db:tx,refresh:true});
    await audit(actor,"content.rerun","content:"+id,"正文重新提取",null,{...result,step},{db:tx,requestId});return result;
  });
}
export async function searchContent(query:string, issue?: string){
  const term=query.trim();
  const filter = z.enum(["failed","unconfirmed","withdrawn"]).optional().parse(issue || undefined);
  if(!term && !filter)return [];
  if(term.length>1000||term.includes("\0"))throw Object.assign(new Error("搜索过长或无效"),{statusCode:400});
  const pattern="%"+term.replace(/[\\%_]/g,"\\$&")+"%";
  const key=identityKeyForUrl(term),fragment=identityKeyForUrl(term,{keepFragment:true});
  return sql`SELECT a.id,coalesce(p.title,a.title) AS title,a.url,s.name AS source,a.discovered_at,a.processing_state,a.body_status,p.visibility
    FROM articles a JOIN sources s ON s.id=a.source_id LEFT JOIN publications p ON p.article_id=a.id
    WHERE a.deleted_at IS NULL AND ${filter==="failed"?sql`a.processing_state='failed'`:filter==="unconfirmed"?sql`a.body_status='unconfirmed'`:
      filter==="withdrawn"?sql`p.visibility='withdrawn'`:sql`true`}
      AND (${!term} OR a.id=${term} OR a.url=${term} OR a.identity_key IN (${key},${fragment})
        OR a.title ILIKE ${pattern} OR p.title ILIKE ${pattern})
    ORDER BY a.discovered_at DESC,a.id LIMIT 50`;
}
export async function contentChain(id:string){
  const [article]=await sql`SELECT a.id,a.source_id,a.url,a.identity_key,a.title,a.author,a.language,a.published_at,a.discovered_at,a.revision,a.body_revision,a.body_quality,a.body_issues,
    a.body_status,a.processing_state,a.processing_error,a.body_refresh_requested_at,s.name AS source_name,s.kind AS source_kind,s.site_fulltext
    FROM articles a JOIN sources s ON s.id=a.source_id WHERE a.id=${id} AND a.deleted_at IS NULL`;
  if(!article)return null;
  const [discoveries,revisions,[decision],history]=await Promise.all([
    sql`SELECT source_id,via,discovered_at FROM article_discoveries WHERE article_id=${id} ORDER BY discovered_at`,
    sql`SELECT revision,title,content_hash,created_at FROM article_revisions WHERE article_id=${id} ORDER BY revision DESC LIMIT 10`,
    sql`SELECT to_jsonb(p) AS publication, to_jsonb(o) - 'article_id' AS override
        FROM articles a LEFT JOIN publications p ON p.article_id=a.id
        LEFT JOIN (SELECT article_id,fields,visibility,reason,version,updated_by,updated_at FROM editorial_overrides) o
          ON o.article_id=a.id WHERE a.id=${id}`,
    auditHistory("content:"+id),
  ]);
  return {article,discoveries,revisions,publication:decision?.publication??null,override:decision?.override??null,history};
}
